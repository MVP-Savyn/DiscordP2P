import { useEffect, useState } from "@webpack/common";

import type { ShareProviderId } from "./types";

export interface ChatUploadItem {
    messageId: string;
    channelId: string;
    taskId: string;
    provider: ShareProviderId;
    filename: string;
    size: number;
    loaded: number;
    total: number;
    speedBps?: number;
    stage: "preparing" | "uploading" | "finalizing";
    cancelled?: boolean;
    onCancel?: () => void;
}

const uploadsByMsgId = new Map<string, ChatUploadItem>();
const listeners = new Set<() => void>();

function emit() {
    for (const fn of listeners) {
        try { fn(); } catch { /* ignore */ }
    }
}

export function registerChatUpload(item: ChatUploadItem) {
    uploadsByMsgId.set(item.messageId, item);
    emit();
}

export function updateChatUpload(messageId: string, patch: Partial<ChatUploadItem>) {
    const existing = uploadsByMsgId.get(messageId);
    if (!existing) return;
    uploadsByMsgId.set(messageId, { ...existing, ...patch });
    emit();
}

export function removeChatUpload(messageId: string) {
    if (!uploadsByMsgId.has(messageId)) return;
    uploadsByMsgId.delete(messageId);
    emit();
}

export function getChatUpload(messageId: string): ChatUploadItem | undefined {
    return uploadsByMsgId.get(messageId);
}

export function useChatUpload(messageId: string): ChatUploadItem | undefined {
    const [item, setItem] = useState<ChatUploadItem | undefined>(() => uploadsByMsgId.get(messageId));
    useEffect(() => {
        setItem(uploadsByMsgId.get(messageId));
        const fn = () => setItem(uploadsByMsgId.get(messageId));
        listeners.add(fn);
        return () => { listeners.delete(fn); };
    }, [messageId]);
    return item;
}
