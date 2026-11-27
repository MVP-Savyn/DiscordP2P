use std::collections::HashMap;

use rand::Rng;
use serde::{Deserialize, Serialize};

const VIEWER_TTL_MS: u64 = 12_000;
const MAX_VIEWERS_PER_SHARE: usize = 250;
const MAX_ROOMS_PER_SHARE: usize = 20;
const ROOM_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

#[derive(Debug, Clone)]
struct ViewerEntry {
    viewer_id: String,
    last_seen_ms: u64,
    room_id: Option<String>,
}

#[derive(Debug, Clone)]
struct WatchRoom {
    room_id: String,
    host_viewer_id: String,
    paused: bool,
    base_time_sec: f64,
    playback_rate: f64,
    updated_at_ms: u64,
    last_explicit_sync_at_ms: u64,
    revision: u64,
    last_controller_id: String,
    allow_all_control: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomActionPayload {
    pub action: Option<String>,
    pub viewer_id: Option<String>,
    pub room_id: Option<String>,
    pub time: Option<f64>,
    pub paused: Option<bool>,
    pub rate: Option<f64>,
    pub known_revision: Option<u64>,
    pub allow_all_control: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerializedRoom {
    pub room_id: String,
    pub expected_time: f64,
    pub paused: bool,
    pub playback_rate: f64,
    pub revision: u64,
    pub last_controller_id: String,
    pub allow_all_control: bool,
    pub is_host: bool,
    pub members: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSnapshot {
    pub server_now_ms: u64,
    pub viewers: usize,
    pub room: Option<SerializedRoom>,
    pub available_rooms: Vec<SerializedRoom>,
}

#[derive(Default)]
pub struct RoomStore {
    viewers_by_token: HashMap<String, HashMap<String, ViewerEntry>>,
    rooms_by_token: HashMap<String, HashMap<String, WatchRoom>>,
}

fn is_valid_viewer_id(id: &str) -> bool {
    (8..=48).contains(&id.len())
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_valid_room_id(id: &str) -> bool {
    (4..=12).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

fn sanitize_time(val: Option<f64>, fallback: f64) -> f64 {
    match val {
        Some(n) if n.is_finite() && n >= 0.0 => n.min(86_400.0 * 7.0),
        _ => fallback,
    }
}

fn sanitize_rate(val: Option<f64>, fallback: f64) -> f64 {
    match val {
        Some(n) if n.is_finite() && (0.25..=4.0).contains(&n) => n,
        _ => fallback,
    }
}

fn compute_expected_time(room: &WatchRoom, now_ms: u64) -> f64 {
    if room.paused {
        return room.base_time_sec.max(0.0);
    }
    let elapsed_sec = (now_ms.saturating_sub(room.updated_at_ms)) as f64 / 1000.0;
    (room.base_time_sec + elapsed_sec * room.playback_rate).max(0.0)
}

fn generate_room_code(existing: &HashMap<String, WatchRoom>) -> String {
    let mut rng = rand::thread_rng();
    for _ in 0..16 {
        let code: String = (0..6)
            .map(|_| ROOM_ALPHABET[rng.gen_range(0..ROOM_ALPHABET.len())] as char)
            .collect();
        if !existing.contains_key(&code) {
            return code;
        }
    }
    format!("{:06X}", rng.gen::<u32>() & 0xFFFFFF)
}

impl RoomStore {
    pub fn clear_token(&mut self, token: &str) {
        self.viewers_by_token.remove(token);
        self.rooms_by_token.remove(token);
    }

    pub fn viewer_count(&mut self, token: &str, now_ms: u64) -> usize {
        self.prune(token, now_ms);
        self.viewers_by_token.get(token).map(|m| m.len()).unwrap_or(0)
    }

    pub fn snapshot(&mut self, token: &str, viewer_id: &str, now_ms: u64) -> RoomSnapshot {
        self.prune(token, now_ms);
        self.build_snapshot(token, viewer_id, now_ms)
    }

    fn prune(&mut self, token: &str, now_ms: u64) {
        if let Some(viewers) = self.viewers_by_token.get_mut(token) {
            viewers.retain(|_, v| now_ms.saturating_sub(v.last_seen_ms) <= VIEWER_TTL_MS);
        }
        let empty_viewers = self.viewers_by_token.get(token).map(|v| v.is_empty()).unwrap_or(true);
        if let Some(rooms) = self.rooms_by_token.get_mut(token) {
            let viewers = self.viewers_by_token.get(token);
            let mut to_remove = Vec::new();
            for (rid, room) in rooms.iter_mut() {
                let mut members = 0usize;
                let mut first_member: Option<String> = None;
                let mut host_present = false;
                if let Some(vmap) = viewers {
                    for v in vmap.values() {
                        if v.room_id.as_deref() == Some(rid.as_str()) {
                            members += 1;
                            if first_member.is_none() {
                                first_member = Some(v.viewer_id.clone());
                            }
                            if v.viewer_id == room.host_viewer_id {
                                host_present = true;
                            }
                        }
                    }
                }
                if members == 0 {
                    if now_ms.saturating_sub(room.updated_at_ms) > VIEWER_TTL_MS {
                        to_remove.push(rid.clone());
                    }
                } else if !host_present {
                    if let Some(fm) = first_member {
                        room.host_viewer_id = fm;
                    }
                }
            }
            for rid in to_remove {
                rooms.remove(&rid);
            }
            if rooms.is_empty() {
                self.rooms_by_token.remove(token);
            }
        }
        if empty_viewers {
            self.viewers_by_token.remove(token);
        }
    }

    fn serialize_room(
        room: &WatchRoom,
        viewers: Option<&HashMap<String, ViewerEntry>>,
        viewer_id: &str,
        now_ms: u64,
    ) -> SerializedRoom {
        let members = viewers
            .map(|vm| vm.values().filter(|v| v.room_id.as_deref() == Some(room.room_id.as_str())).count())
            .unwrap_or(0);
        let expected = (compute_expected_time(room, now_ms) * 1000.0).round() / 1000.0;
        SerializedRoom {
            room_id: room.room_id.clone(),
            expected_time: expected,
            paused: room.paused,
            playback_rate: room.playback_rate,
            revision: room.revision,
            last_controller_id: room.last_controller_id.clone(),
            allow_all_control: room.allow_all_control,
            is_host: room.host_viewer_id == viewer_id,
            members,
        }
    }

    fn build_snapshot(&self, token: &str, viewer_id: &str, now_ms: u64) -> RoomSnapshot {
        let viewers = self.viewers_by_token.get(token);
        let rooms = self.rooms_by_token.get(token);

        let joined_room_id = viewers
            .and_then(|vm| vm.get(viewer_id))
            .and_then(|v| v.room_id.clone());

        let joined_room = joined_room_id
            .as_deref()
            .and_then(|rid| rooms.and_then(|rm| rm.get(rid)))
            .map(|r| Self::serialize_room(r, viewers, viewer_id, now_ms));

        let mut avail: Vec<&WatchRoom> = rooms.map(|rm| rm.values().collect()).unwrap_or_default();
        avail.sort_by(|a, b| b.updated_at_ms.cmp(&a.updated_at_ms));
        let available_rooms = avail
            .into_iter()
            .map(|r| Self::serialize_room(r, viewers, viewer_id, now_ms))
            .collect();

        RoomSnapshot {
            server_now_ms: now_ms,
            viewers: viewers.map(|v| v.len()).unwrap_or(0),
            room: joined_room,
            available_rooms,
        }
    }

    fn detach_viewer(&mut self, token: &str, viewer_id: &str, now_ms: u64) {
        let prev_room_id = {
            let Some(viewers) = self.viewers_by_token.get_mut(token) else { return };
            let Some(v) = viewers.get_mut(viewer_id) else { return };
            v.room_id.take()
        };
        let Some(prev_rid) = prev_room_id else { return };

        let remaining: Vec<String> = self
            .viewers_by_token
            .get(token)
            .map(|vm| {
                vm.values()
                    .filter(|v| v.room_id.as_deref() == Some(prev_rid.as_str()) && v.viewer_id != viewer_id)
                    .map(|v| v.viewer_id.clone())
                    .collect()
            })
            .unwrap_or_default();

        if let Some(rooms) = self.rooms_by_token.get_mut(token) {
            if remaining.is_empty() {
                rooms.remove(&prev_rid);
            } else if let Some(room) = rooms.get_mut(&prev_rid) {
                if room.host_viewer_id == viewer_id {
                    room.base_time_sec = compute_expected_time(room, now_ms);
                    room.updated_at_ms = now_ms;
                    room.host_viewer_id = remaining[0].clone();
                }
            }
        }
    }

    pub fn handle_action(
        &mut self,
        token: &str,
        body: RoomActionPayload,
        now_ms: u64,
    ) -> Result<serde_json::Value, (u16, serde_json::Value)> {
        self.prune(token, now_ms);

        let viewer_id = body.viewer_id.unwrap_or_default();
        if !is_valid_viewer_id(&viewer_id) {
            return Err((400, serde_json::json!({ "error": "Invalid viewerId" })));
        }

        let action = body.action.as_deref().unwrap_or("heartbeat");

        if action == "leave_viewer" {
            self.detach_viewer(token, &viewer_id, now_ms);
            if let Some(viewers) = self.viewers_by_token.get_mut(token) {
                viewers.remove(&viewer_id);
                if viewers.is_empty() {
                    self.viewers_by_token.remove(token);
                }
            }
            return Ok(serde_json::json!({ "ok": true }));
        }

        {
            let viewers = self.viewers_by_token.entry(token.to_string()).or_default();
            if !viewers.contains_key(&viewer_id) && viewers.len() >= MAX_VIEWERS_PER_SHARE {
                return Err((429, serde_json::json!({ "error": "Room viewer limit reached" })));
            }
            viewers
                .entry(viewer_id.clone())
                .and_modify(|v| v.last_seen_ms = now_ms)
                .or_insert_with(|| ViewerEntry {
                    viewer_id: viewer_id.clone(),
                    last_seen_ms: now_ms,
                    room_id: None,
                });
        }

        let req_room_id = body
            .room_id
            .as_deref()
            .unwrap_or("")
            .trim()
            .to_ascii_uppercase();
        if !req_room_id.is_empty() && !is_valid_room_id(&req_room_id) {
            return Err((400, serde_json::json!({ "error": "Invalid roomId" })));
        }

        match action {
            "create" => {
                let current_count = self.rooms_by_token.get(token).map(|r| r.len()).unwrap_or(0);
                if current_count >= MAX_ROOMS_PER_SHARE {
                    return Err((429, serde_json::json!({ "error": "Too many active sessions" })));
                }
                self.detach_viewer(token, &viewer_id, now_ms);
                let rooms = self.rooms_by_token.entry(token.to_string()).or_default();
                let room_id = generate_room_code(rooms);
                rooms.insert(
                    room_id.clone(),
                    WatchRoom {
                        room_id: room_id.clone(),
                        host_viewer_id: viewer_id.clone(),
                        paused: body.paused.unwrap_or(false),
                        base_time_sec: sanitize_time(body.time, 0.0),
                        playback_rate: sanitize_rate(body.rate, 1.0),
                        updated_at_ms: now_ms,
                        last_explicit_sync_at_ms: now_ms,
                        revision: 1,
                        last_controller_id: viewer_id.clone(),
                        allow_all_control: body.allow_all_control.unwrap_or(false),
                    },
                );
                if let Some(v) = self.viewers_by_token.get_mut(token).and_then(|vm| vm.get_mut(&viewer_id)) {
                    v.room_id = Some(room_id);
                }
            }
            "join" => {
                let target_id = {
                    let rooms = self.rooms_by_token.get(token);
                    if !req_room_id.is_empty() {
                        rooms.and_then(|rm| rm.get(&req_room_id)).map(|r| r.room_id.clone())
                    } else {
                        rooms.and_then(|rm| {
                            rm.values()
                                .max_by_key(|r| r.updated_at_ms)
                                .map(|r| r.room_id.clone())
                        })
                    }
                };
                let Some(tid) = target_id else {
                    let mut val = serde_json::to_value(self.build_snapshot(token, &viewer_id, now_ms)).unwrap();
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert("error".to_string(), serde_json::json!("Sesión no encontrada o finalizada."));
                    }
                    return Err((404, val));
                };
                let current_rid = self
                    .viewers_by_token
                    .get(token)
                    .and_then(|vm| vm.get(&viewer_id))
                    .and_then(|v| v.room_id.clone());
                if current_rid.as_deref() != Some(tid.as_str()) {
                    self.detach_viewer(token, &viewer_id, now_ms);
                    if let Some(v) = self.viewers_by_token.get_mut(token).and_then(|vm| vm.get_mut(&viewer_id)) {
                        v.room_id = Some(tid);
                    }
                }
            }
            "leave" => {
                self.detach_viewer(token, &viewer_id, now_ms);
            }
            "config" => {
                let rid = self
                    .viewers_by_token
                    .get(token)
                    .and_then(|vm| vm.get(&viewer_id))
                    .and_then(|v| v.room_id.clone());
                if let (Some(rid), Some(allow)) = (rid, body.allow_all_control) {
                    if let Some(room) = self.rooms_by_token.get_mut(token).and_then(|rm| rm.get_mut(&rid)) {
                        if room.host_viewer_id == viewer_id {
                            room.allow_all_control = allow;
                            room.revision += 1;
                        }
                    }
                }
            }
            "sync" => {
                let rid = self
                    .viewers_by_token
                    .get(token)
                    .and_then(|vm| vm.get(&viewer_id))
                    .and_then(|v| v.room_id.clone());
                if let Some(rid) = rid {
                    if let Some(room) = self.rooms_by_token.get_mut(token).and_then(|rm| rm.get_mut(&rid)) {
                        if room.host_viewer_id == viewer_id || room.allow_all_control {
                            if let Some(t) = body.time {
                                room.base_time_sec = sanitize_time(Some(t), room.base_time_sec);
                            }
                            if let Some(p) = body.paused {
                                room.paused = p;
                            }
                            if let Some(r) = body.rate {
                                room.playback_rate = sanitize_rate(Some(r), room.playback_rate);
                            }
                            room.updated_at_ms = now_ms;
                            room.last_explicit_sync_at_ms = now_ms;
                            room.revision += 1;
                            room.last_controller_id = viewer_id.clone();
                        }
                    }
                }
            }
            _ => {
                // heartbeat
                let rid = self
                    .viewers_by_token
                    .get(token)
                    .and_then(|vm| vm.get(&viewer_id))
                    .and_then(|v| v.room_id.clone());
                if let Some(rid) = rid {
                    if let Some(room) = self.rooms_by_token.get_mut(token).and_then(|rm| rm.get_mut(&rid)) {
                        let host_has_rev = body.known_revision == Some(room.revision);
                        if room.host_viewer_id == viewer_id
                            && body.time.is_some()
                            && host_has_rev
                            && now_ms.saturating_sub(room.last_explicit_sync_at_ms) > 1000
                        {
                            room.base_time_sec = sanitize_time(body.time, room.base_time_sec);
                            if let Some(p) = body.paused {
                                room.paused = p;
                            }
                            if let Some(r) = body.rate {
                                room.playback_rate = sanitize_rate(Some(r), room.playback_rate);
                            }
                            room.updated_at_ms = now_ms;
                        }
                    }
                }
            }
        }

        Ok(serde_json::to_value(self.build_snapshot(token, &viewer_id, now_ms)).unwrap())
    }
}
