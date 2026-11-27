using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

namespace DiscordP2PInstaller
{
    public class InstallerForm : Form
    {
        private const string AppVersion = "2.0.0";
        private const string RepoSlug = "MVP-Savyn/DiscordP2P";
        private const string StandaloneUrl = "https://github.com/" + RepoSlug + "/releases/latest/download/DiscordP2P-Standalone.exe";
        private const string VencordBundleUrl = "https://github.com/" + RepoSlug + "/releases/latest/download/DiscordP2P-Vencord-Bundle.zip";
        private const string WebUrl = "https://mvp-savyn.github.io/DiscordP2P/";
        private const string UninstallRegKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\DiscordP2P";

        private CheckBox chkStandalone;
        private CheckBox chkContextMenu;
        private CheckBox chkAutostart;
        private CheckBox chkVencord;
        private Button btnInstall;
        private Button btnUninstall;
        private Button btnWeb;
        private ProgressBar progressBar;
        private TextBox txtLog;
        private Label lblStatus;
        private bool busy;

        public InstallerForm(bool autoUninstall)
        {
            Text = "DiscordP2P v" + AppVersion + " — Instalador Windows";
            Size = new Size(620, 595);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(7, 11, 16);
            ForeColor = Color.FromArgb(244, 246, 250);
            Font = new Font("Segoe UI", 9.5f);

            var lblTitle = new Label
            {
                Text = "DiscordP2P",
                Font = new Font("Segoe UI", 20f, FontStyle.Bold),
                ForeColor = Color.FromArgb(0, 212, 255),
                Location = new Point(26, 16),
                AutoSize = true
            };
            Controls.Add(lblTitle);

            var lblVer = new Label
            {
                Text = "v" + AppVersion + " · RUST NATIVO",
                Font = new Font("Segoe UI", 8f, FontStyle.Bold),
                ForeColor = Color.FromArgb(134, 239, 172),
                BackColor = Color.FromArgb(16, 42, 30),
                Location = new Point(192, 27),
                Padding = new Padding(6, 3, 6, 3),
                AutoSize = true
            };
            Controls.Add(lblVer);

            var lblSub = new Label
            {
                Text = "Archivos sin límite (0 €) · Reproductor mpv · Watch Together! · Rich Presence TMDb",
                Font = new Font("Segoe UI", 9.1f),
                ForeColor = Color.FromArgb(148, 163, 184),
                Location = new Point(28, 54),
                AutoSize = true
            };
            Controls.Add(lblSub);

            // Card 1: Standalone Rust System Tray App
            var card1 = MakeCard(26, 90, 552, 144);
            chkStandalone = new CheckBox
            {
                Text = "App en 2º plano sin Vencord (Rust · 0 terminales · System Tray)",
                Font = new Font("Segoe UI", 10.2f, FontStyle.Bold),
                ForeColor = Color.White,
                Checked = true,
                Location = new Point(16, 12),
                AutoSize = true
            };
            var lblCard1 = new Label
            {
                Text = "100% ToS Safe (no modifica Discord). Motor nativo en Rust (~4 MB, ~10 MB RAM),\nicono junto al reloj, Cloudflare/Litterbox (1h–72h)/Gofile y Rich Presence IPC.",
                ForeColor = Color.FromArgb(156, 163, 175),
                Location = new Point(36, 38),
                Size = new Size(500, 36)
            };
            chkContextMenu = new CheckBox
            {
                Text = "Añadir «Compartir con DiscordP2P» al clic derecho de Windows",
                ForeColor = Color.FromArgb(0, 212, 255),
                Checked = true,
                Location = new Point(36, 80),
                AutoSize = true
            };
            chkAutostart = new CheckBox
            {
                Text = "Iniciar silenciosamente en segundo plano al encender Windows",
                ForeColor = Color.FromArgb(203, 213, 225),
                Checked = true,
                Location = new Point(36, 108),
                AutoSize = true
            };
            chkStandalone.CheckedChanged += (s, e) =>
            {
                chkContextMenu.Enabled = chkStandalone.Checked;
                chkAutostart.Enabled = chkStandalone.Checked;
            };
            card1.Controls.Add(chkStandalone);
            card1.Controls.Add(lblCard1);
            card1.Controls.Add(chkContextMenu);
            card1.Controls.Add(chkAutostart);
            Controls.Add(card1);

            // Card 2: Vencord Plugin
            var card2 = MakeCard(26, 244, 552, 96);
            chkVencord = new CheckBox
            {
                Text = "Plugin integrado dentro de Discord (Vencord 1-clic)",
                Font = new Font("Segoe UI", 10.2f, FontStyle.Bold),
                ForeColor = Color.White,
                Checked = false,
                Location = new Point(16, 12),
                AutoSize = true
            };
            var lblCard2 = new Label
            {
                Text = "Inyecta el bundle precompilado en Discord para arrastrar archivos directo al chat\ny recibir avisos automáticos de actualización dentro de Discord. Reinicia Discord.",
                ForeColor = Color.FromArgb(156, 163, 175),
                Location = new Point(36, 40),
                Size = new Size(500, 44)
            };
            card2.Controls.Add(chkVencord);
            card2.Controls.Add(lblCard2);
            Controls.Add(card2);

            lblStatus = new Label
            {
                Text = "Registrado oficialmente en Configuración → Aplicaciones instaladas de Windows.",
                ForeColor = Color.FromArgb(203, 213, 225),
                Location = new Point(28, 352),
                Size = new Size(550, 20)
            };
            Controls.Add(lblStatus);

            progressBar = new ProgressBar
            {
                Location = new Point(26, 376),
                Size = new Size(552, 14),
                Minimum = 0,
                Maximum = 100
            };
            Controls.Add(progressBar);

            txtLog = new TextBox
            {
                Location = new Point(26, 400),
                Size = new Size(552, 94),
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                BackColor = Color.FromArgb(10, 14, 20),
                ForeColor = Color.FromArgb(148, 226, 213),
                BorderStyle = BorderStyle.FixedSingle,
                Font = new Font("Consolas", 8.5f)
            };
            Controls.Add(txtLog);

            btnInstall = new Button
            {
                Text = "Instalar / Actualizar",
                Location = new Point(26, 506),
                Size = new Size(210, 38),
                BackColor = Color.FromArgb(0, 180, 230),
                ForeColor = Color.FromArgb(5, 8, 12),
                FlatStyle = FlatStyle.Flat,
                Font = new Font("Segoe UI", 10f, FontStyle.Bold),
                Cursor = Cursors.Hand
            };
            btnInstall.FlatAppearance.BorderSize = 0;
            btnInstall.Click += async (s, e) => await RunInstallAsync();
            Controls.Add(btnInstall);

            btnUninstall = new Button
            {
                Text = "Desinstalar",
                Location = new Point(248, 506),
                Size = new Size(140, 38),
                BackColor = Color.FromArgb(30, 36, 48),
                ForeColor = Color.FromArgb(248, 113, 113),
                FlatStyle = FlatStyle.Flat,
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
                Cursor = Cursors.Hand
            };
            btnUninstall.FlatAppearance.BorderColor = Color.FromArgb(80, 40, 48);
            btnUninstall.Click += async (s, e) => await RunUninstallAsync();
            Controls.Add(btnUninstall);

            btnWeb = new Button
            {
                Text = "Web / Ayuda",
                Location = new Point(448, 506),
                Size = new Size(130, 38),
                BackColor = Color.FromArgb(22, 28, 38),
                ForeColor = Color.FromArgb(203, 213, 225),
                FlatStyle = FlatStyle.Flat,
                Font = new Font("Segoe UI", 9.5f),
                Cursor = Cursors.Hand
            };
            btnWeb.FlatAppearance.BorderColor = Color.FromArgb(45, 55, 72);
            btnWeb.Click += (s, e) => Process.Start(new ProcessStartInfo(WebUrl) { UseShellExecute = true });
            Controls.Add(btnWeb);

            if (autoUninstall)
            {
                Shown += async (s, e) => await RunUninstallAsync();
            }
        }

        private Panel MakeCard(int x, int y, int w, int h)
        {
            return new Panel
            {
                Location = new Point(x, y),
                Size = new Size(w, h),
                BackColor = Color.FromArgb(14, 20, 29),
                BorderStyle = BorderStyle.FixedSingle
            };
        }

        private void Log(string msg)
        {
            if (InvokeRequired)
            {
                Invoke(new Action<string>(Log), msg);
                return;
            }
            txtLog.AppendText("[" + DateTime.Now.ToString("HH:mm:ss") + "] " + msg + Environment.NewLine);
            lblStatus.Text = msg;
        }

        private void SetProgress(int pct)
        {
            if (InvokeRequired)
            {
                Invoke(new Action<int>(SetProgress), pct);
                return;
            }
            progressBar.Value = Math.Max(0, Math.Min(100, pct));
        }

        private void SetBusy(bool value)
        {
            busy = value;
            btnInstall.Enabled = !value;
            btnUninstall.Enabled = !value;
            chkStandalone.Enabled = !value;
            chkVencord.Enabled = !value;
            chkContextMenu.Enabled = !value && chkStandalone.Checked;
            chkAutostart.Enabled = !value && chkStandalone.Checked;
        }

        private static string GetInstallDir()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "DiscordP2P"
            );
        }

        private async Task DownloadFileAsync(string url, string destPath, int startPct, int endPct)
        {
            string tmp = destPath + ".tmp";
            using (var wc = new WebClient())
            {
                wc.Headers.Add("User-Agent", "DiscordP2P-Installer/" + AppVersion);
                wc.DownloadProgressChanged += (s, e) =>
                {
                    int mapped = startPct + (int)((endPct - startPct) * (e.ProgressPercentage / 100.0));
                    SetProgress(mapped);
                };
                await wc.DownloadFileTaskAsync(new Uri(url), tmp);
            }
            if (File.Exists(destPath)) File.Delete(destPath);
            File.Move(tmp, destPath);
        }

        private static void CreateShortcut(string shortcutPath, string targetPath, string description)
        {
            string ps = "$ws = New-Object -ComObject WScript.Shell; " +
                        "$sc = $ws.CreateShortcut('" + shortcutPath.Replace("'", "''") + "'); " +
                        "$sc.TargetPath = '" + targetPath.Replace("'", "''") + "'; " +
                        "$sc.WorkingDirectory = '" + Path.GetDirectoryName(targetPath).Replace("'", "''") + "'; " +
                        "$sc.Description = '" + description.Replace("'", "''") + "'; " +
                        "$sc.Save()";
            var psi = new ProcessStartInfo("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -Command \"" + ps.Replace("\"", "\\\"") + "\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true
            };
            using (var p = Process.Start(psi))
            {
                if (p != null) p.WaitForExit(8000);
            }
        }

        private static void RegisterContextMenu(string exePath)
        {
            using (var key = Registry.CurrentUser.CreateSubKey(@"Software\Classes\*\shell\DiscordP2P"))
            {
                key.SetValue("", "Compartir con DiscordP2P");
                key.SetValue("Icon", exePath);
            }
            using (var cmd = Registry.CurrentUser.CreateSubKey(@"Software\Classes\*\shell\DiscordP2P\command"))
            {
                cmd.SetValue("", "\"" + exePath + "\" \"%1\"");
            }
        }

        private static void RemoveContextMenu()
        {
            try { Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\*\shell\DiscordP2P", false); } catch { }
        }

        private static void SetAutostart(string exePath, bool enabled)
        {
            using (var key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run"))
            {
                if (enabled)
                    key.SetValue("DiscordP2P", "\"" + exePath + "\" --silent");
                else
                    key.DeleteValue("DiscordP2P", false);
            }
        }

        private static void RegisterWindowsUninstallEntry(string installDir, string iconExePath, string uninstallerPath)
        {
            long totalBytes = 0;
            try
            {
                foreach (var f in Directory.GetFiles(installDir, "*", SearchOption.AllDirectories))
                {
                    totalBytes += new FileInfo(f).Length;
                }
            }
            catch { }

            using (var key = Registry.CurrentUser.CreateSubKey(UninstallRegKey))
            {
                key.SetValue("DisplayName", "DiscordP2P");
                key.SetValue("DisplayVersion", AppVersion);
                key.SetValue("Publisher", "MVP-Savyn");
                key.SetValue("InstallLocation", installDir);
                key.SetValue("DisplayIcon", iconExePath);
                key.SetValue("UninstallString", "\"" + uninstallerPath + "\" --uninstall");
                key.SetValue("URLInfoAbout", WebUrl);
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                key.SetValue("EstimatedSize", (int)Math.Max(1024, totalBytes / 1024), RegistryValueKind.DWord);
            }
        }

        private static void RemoveWindowsUninstallEntry()
        {
            try { Registry.CurrentUser.DeleteSubKeyTree(UninstallRegKey, false); } catch { }
        }

        private static List<string> FindDiscordResourceDirs()
        {
            var found = new List<string>();
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            foreach (var flavor in new[] { "Discord", "DiscordPTB", "DiscordCanary" })
            {
                string root = Path.Combine(local, flavor);
                if (!Directory.Exists(root)) continue;
                var appDirs = Directory.GetDirectories(root, "app-*");
                Array.Sort(appDirs, StringComparer.OrdinalIgnoreCase);
                if (appDirs.Length > 0)
                {
                    string res = Path.Combine(appDirs[appDirs.Length - 1], "resources");
                    if (Directory.Exists(res)) found.Add(res);
                }
            }
            return found;
        }

        private static void KillDiscordProcesses()
        {
            foreach (var name in new[] { "Discord", "DiscordPTB", "DiscordCanary" })
            {
                foreach (var proc in Process.GetProcessesByName(name))
                {
                    try
                    {
                        proc.Kill();
                        proc.WaitForExit(3000);
                    }
                    catch { }
                }
            }
        }

        private static void WriteVencordShimAsar(string asarPath, string patcherJsPath)
        {
            string escapedPatcher = patcherJsPath.Replace("\\", "\\\\").Replace("\"", "\\\"");
            byte[] indexBytes = Encoding.UTF8.GetBytes("require(\"" + escapedPatcher + "\")");
            byte[] pkgBytes = Encoding.UTF8.GetBytes("{\n\t\"name\": \"discord\",\n\t\"main\": \"index.js\"\n}");

            string headerJson = "{\"files\":{\"index.js\":{\"size\":" + indexBytes.Length +
                                ",\"offset\":\"0\"},\"package.json\":{\"size\":" + pkgBytes.Length +
                                ",\"offset\":\"" + indexBytes.Length + "\"}}}";
            byte[] headerBytes = Encoding.UTF8.GetBytes(headerJson);

            int pad = (4 - (headerBytes.Length % 4)) % 4;
            int alignedHeaderLen = headerBytes.Length + pad;

            using (var fs = new FileStream(asarPath, FileMode.Create, FileAccess.Write))
            using (var bw = new BinaryWriter(fs))
            {
                bw.Write((uint)4);
                bw.Write((uint)(alignedHeaderLen + 8));
                bw.Write((uint)(alignedHeaderLen + 4));
                bw.Write((uint)headerBytes.Length);
                bw.Write(headerBytes);
                for (int i = 0; i < pad; i++) bw.Write((byte)0);
                bw.Write(indexBytes);
                bw.Write(pkgBytes);
            }
        }

        private static void EnsureDiscordP2PEnabledInVencordSettings()
        {
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            string settingsDir = Path.Combine(appData, "Vencord", "settings");
            string settingsPath = Path.Combine(settingsDir, "settings.json");
            Directory.CreateDirectory(settingsDir);

            if (!File.Exists(settingsPath))
            {
                File.WriteAllText(settingsPath, "{\n  \"plugins\": {\n    \"DiscordP2P\": {\n      \"enabled\": true\n    }\n  }\n}\n", Encoding.UTF8);
                return;
            }

            string raw = File.ReadAllText(settingsPath, Encoding.UTF8);
            if (raw.Contains("\"DiscordP2P\""))
            {
                raw = Regex.Replace(
                    raw,
                    "(\"DiscordP2P\"\\s*:\\s*\\{[^{}]*?\"enabled\"\\s*:\\s*)false",
                    "$1true",
                    RegexOptions.Singleline
                );
                File.WriteAllText(settingsPath, raw, Encoding.UTF8);
            }
            else if (raw.Contains("\"plugins\""))
            {
                if (Regex.IsMatch(raw, "\"plugins\"\\s*:\\s*\\{\\s*\\}", RegexOptions.Singleline))
                {
                    raw = Regex.Replace(
                        raw,
                        "(\"plugins\"\\s*:\\s*\\{)\\s*(\\})",
                        "$1\n    \"DiscordP2P\": { \"enabled\": true }\n  $2",
                        RegexOptions.Singleline
                    );
                }
                else
                {
                    raw = Regex.Replace(
                        raw,
                        "(\"plugins\"\\s*:\\s*\\{)",
                        "$1\n    \"DiscordP2P\": { \"enabled\": true },",
                        RegexOptions.Singleline
                    );
                }
                File.WriteAllText(settingsPath, raw, Encoding.UTF8);
            }
        }

        private async Task RunInstallAsync()
        {
            if (busy) return;
            if (!chkStandalone.Checked && !chkVencord.Checked)
            {
                MessageBox.Show("Selecciona al menos una opción para instalar.", "DiscordP2P", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            SetBusy(true);
            SetProgress(2);
            txtLog.Clear();

            string installDir = GetInstallDir();
            Directory.CreateDirectory(installDir);
            string installedStandaloneExe = null;
            bool relaunchDiscord = false;

            try
            {
                if (chkStandalone.Checked)
                {
                    Log("Descargando DiscordP2P-Standalone.exe (Rust nativo, sin terminal)...");
                    string exePath = Path.Combine(installDir, "DiscordP2P-Standalone.exe");
                    foreach (var p in Process.GetProcessesByName("DiscordP2P-Standalone"))
                    {
                        try { p.Kill(); p.WaitForExit(2000); } catch { }
                    }
                    await DownloadFileAsync(StandaloneUrl, exePath, 5, chkVencord.Checked ? 55 : 86);
                    installedStandaloneExe = exePath;

                    Log("Creando accesos directos en Escritorio y Menú Inicio...");
                    string desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "DiscordP2P.lnk");
                    string startMenuLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "DiscordP2P.lnk");
                    CreateShortcut(desktopLnk, exePath, "DiscordP2P — Envía archivos sin límite");
                    CreateShortcut(startMenuLnk, exePath, "DiscordP2P — Envía archivos sin límite");

                    if (chkContextMenu.Checked)
                    {
                        Log("Registrando clic derecho «Compartir con DiscordP2P»...");
                        RegisterContextMenu(exePath);
                    }
                    else
                    {
                        RemoveContextMenu();
                    }

                    SetAutostart(exePath, chkAutostart.Checked);
                    Log(chkAutostart.Checked ? "Inicio silencioso con Windows activado." : "Inicio con Windows desactivado.");
                }

                if (chkVencord.Checked)
                {
                    var discordDirs = FindDiscordResourceDirs();
                    if (discordDirs.Count == 0)
                    {
                        throw new Exception("No se encontró Discord instalado en %LOCALAPPDATA%\\Discord.");
                    }

                    Log("Descargando bundle precompilado de Vencord + DiscordP2P...");
                    string zipPath = Path.Combine(installDir, "DiscordP2P-Vencord-Bundle.zip");
                    string distDir = Path.Combine(installDir, "vencord-dist");
                    await DownloadFileAsync(VencordBundleUrl, zipPath, chkStandalone.Checked ? 60 : 10, 86);

                    Log("Extrayendo bundle...");
                    if (Directory.Exists(distDir)) Directory.Delete(distDir, true);
                    ZipFile.ExtractToDirectory(zipPath, distDir);
                    try { File.Delete(zipPath); } catch { }

                    string patcherJs = Path.Combine(distDir, "patcher.js");
                    if (!File.Exists(patcherJs))
                    {
                        throw new Exception("El bundle descargado no contiene patcher.js.");
                    }

                    Log("Cerrando Discord para inyectar el plugin...");
                    KillDiscordProcesses();
                    await Task.Delay(1200);

                    foreach (string resDir in discordDirs)
                    {
                        string appAsar = Path.Combine(resDir, "app.asar");
                        string origAsar = Path.Combine(resDir, "_app.asar");

                        if (Directory.Exists(appAsar))
                        {
                            Directory.Delete(appAsar, true);
                        }
                        else if (File.Exists(appAsar) && !File.Exists(origAsar))
                        {
                            File.Move(appAsar, origAsar);
                        }

                        WriteVencordShimAsar(appAsar, patcherJs);
                        Log("Inyectado en: " + resDir);
                    }

                    EnsureDiscordP2PEnabledInVencordSettings();
                    relaunchDiscord = true;
                    Log("Plugin DiscordP2P activado en Vencord.");
                }

                // Register official Windows Installed Apps entry & copy uninstaller
                string uninstallerPath = Path.Combine(installDir, "DiscordP2P-Uninstall.exe");
                string selfExe = Application.ExecutablePath;
                if (!string.Equals(selfExe, uninstallerPath, StringComparison.OrdinalIgnoreCase))
                {
                    try { File.Copy(selfExe, uninstallerPath, true); } catch { }
                }
                RegisterWindowsUninstallEntry(installDir, installedStandaloneExe ?? uninstallerPath, uninstallerPath);
                Log("Registrado en Configuración → Aplicaciones instaladas de Windows.");

                SetProgress(100);
                Log("¡Instalación completada con éxito!");

                if (relaunchDiscord)
                {
                    string updateExe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Discord", "Update.exe");
                    if (File.Exists(updateExe))
                    {
                        Process.Start(new ProcessStartInfo(updateExe, "--processStart Discord.exe") { UseShellExecute = true });
                    }
                }

                if (installedStandaloneExe != null)
                {
                    var launch = MessageBox.Show(
                        "¡Instalación completada!\n\nDiscordP2P funciona en segundo plano (sin terminal) con un icono junto al reloj.\n¿Quieres iniciarlo ahora?",
                        "DiscordP2P Instalado",
                        MessageBoxButtons.YesNo,
                        MessageBoxIcon.Information
                    );
                    if (launch == DialogResult.Yes)
                    {
                        Process.Start(new ProcessStartInfo(installedStandaloneExe)
                        {
                            WorkingDirectory = Path.GetDirectoryName(installedStandaloneExe),
                            UseShellExecute = true
                        });
                    }
                }
                else
                {
                    MessageBox.Show("¡Plugin DiscordP2P instalado en Discord! Discord se está reiniciando.", "DiscordP2P", MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
            }
            catch (Exception ex)
            {
                Log("ERROR: " + ex.Message);
                MessageBox.Show("Error durante la instalación:\n\n" + ex.Message, "Error — DiscordP2P", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally
            {
                SetBusy(false);
            }
        }

        private async Task RunUninstallAsync()
        {
            if (busy) return;
            var confirm = MessageBox.Show(
                "¿Deseas desinstalar DiscordP2P (App en 2º plano, inicio con Windows, accesos directos, clic derecho y parche en Discord)?",
                "Desinstalar DiscordP2P",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question
            );
            if (confirm != DialogResult.Yes) return;

            SetBusy(true);
            SetProgress(10);
            txtLog.Clear();

            try
            {
                Log("Cerrando procesos de DiscordP2P...");
                foreach (var p in Process.GetProcessesByName("DiscordP2P-Standalone"))
                {
                    try { p.Kill(); p.WaitForExit(2000); } catch { }
                }
                RemoveContextMenu();
                SetAutostart("", false);
                RemoveWindowsUninstallEntry();

                string desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "DiscordP2P.lnk");
                string startMenuLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "DiscordP2P.lnk");
                if (File.Exists(desktopLnk)) File.Delete(desktopLnk);
                if (File.Exists(startMenuLnk)) File.Delete(startMenuLnk);

                SetProgress(50);
                var discordDirs = FindDiscordResourceDirs();
                bool restoredAny = false;
                foreach (string resDir in discordDirs)
                {
                    string appAsar = Path.Combine(resDir, "app.asar");
                    string origAsar = Path.Combine(resDir, "_app.asar");
                    if (File.Exists(origAsar))
                    {
                        KillDiscordProcesses();
                        await Task.Delay(900);
                        if (Directory.Exists(appAsar)) Directory.Delete(appAsar, true);
                        else if (File.Exists(appAsar)) File.Delete(appAsar);
                        File.Move(origAsar, appAsar);
                        restoredAny = true;
                        Log("Discord restaurado a original en: " + resDir);
                    }
                }

                string installDir = GetInstallDir();
                string selfExe = Application.ExecutablePath;
                if (Directory.Exists(installDir))
                {
                    if (selfExe.StartsWith(installDir, StringComparison.OrdinalIgnoreCase))
                    {
                        // Schedule self-cleanup after exit
                        Process.Start(new ProcessStartInfo("cmd.exe", "/c ping 127.0.0.1 -n 3 > nul & rd /s /q \"" + installDir + "\"")
                        {
                            UseShellExecute = false,
                            CreateNoWindow = true
                        });
                    }
                    else
                    {
                        Directory.Delete(installDir, true);
                    }
                }

                SetProgress(100);
                Log("DiscordP2P desinstalado correctamente.");
                MessageBox.Show(
                    restoredAny
                        ? "DiscordP2P desinstalado y Discord restaurado al estado original."
                        : "DiscordP2P desinstalado correctamente.",
                    "Desinstalación completa",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information
                );
                if (selfExe.StartsWith(installDir, StringComparison.OrdinalIgnoreCase))
                {
                    Application.Exit();
                }
            }
            catch (Exception ex)
            {
                Log("ERROR: " + ex.Message);
                MessageBox.Show("Error al desinstalar:\n\n" + ex.Message, "Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally
            {
                SetBusy(false);
            }
        }

        [STAThread]
        public static void Main(string[] args)
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)3072;
            bool autoUninstall = false;
            if (args != null)
            {
                foreach (var a in args)
                {
                    if (string.Equals(a, "--uninstall", StringComparison.OrdinalIgnoreCase))
                        autoUninstall = true;
                }
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new InstallerForm(autoUninstall));
        }
    }
}
