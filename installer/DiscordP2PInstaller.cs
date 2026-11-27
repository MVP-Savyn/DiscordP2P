using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

namespace DiscordP2PInstaller
{
    public class InstallerForm : Form
    {
        private const string RepoSlug = "MVP-Savyn/DiscordP2P";
        private const string StandaloneUrl = "https://github.com/" + RepoSlug + "/releases/latest/download/DiscordP2P-Standalone.exe";
        private const string WebUrl = "https://mvp-savyn.github.io/DiscordP2P/";

        private CheckBox chkDesktopShortcut;
        private CheckBox chkStartMenuShortcut;
        private CheckBox chkContextMenu;
        private Button btnInstall;
        private Button btnUninstall;
        private Button btnWeb;
        private ProgressBar progressBar;
        private TextBox txtLog;
        private Label lblStatus;
        private bool busy;

        public InstallerForm()
        {
            Text = "DiscordP2P — Instalador Windows";
            Size = new Size(600, 495);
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

            var lblBadge = new Label
            {
                Text = "100% INDEPENDIENTE · SIN MODIFICAR DISCORD",
                Font = new Font("Segoe UI", 7.8f, FontStyle.Bold),
                ForeColor = Color.FromArgb(134, 239, 172),
                BackColor = Color.FromArgb(16, 42, 30),
                Location = new Point(194, 27),
                Padding = new Padding(6, 3, 6, 3),
                AutoSize = true
            };
            Controls.Add(lblBadge);

            var lblSub = new Label
            {
                Text = "Envía archivos sin límite (0 €) · Reproductor mpv · Watch Together! · Rich Presence oficial IPC",
                Font = new Font("Segoe UI", 9f),
                ForeColor = Color.FromArgb(148, 163, 184),
                Location = new Point(28, 56),
                AutoSize = true
            };
            Controls.Add(lblSub);

            // Card: Standalone options
            var card = new Panel
            {
                Location = new Point(26, 90),
                Size = new Size(532, 146),
                BackColor = Color.FromArgb(14, 20, 29),
                BorderStyle = BorderStyle.FixedSingle
            };

            var lblInfo = new Label
            {
                Text = "Se instalará en %LOCALAPPDATA%\\DiscordP2P sin tocar tu cliente de Discord.\nIncluye panel local, Cloudflare Tunnel / Litterbox / Gofile y Rich Presence oficial.",
                ForeColor = Color.FromArgb(180, 192, 208),
                Location = new Point(16, 14),
                Size = new Size(500, 36)
            };

            chkContextMenu = new CheckBox
            {
                Text = "Añadir «Compartir con DiscordP2P» al menú clic derecho de Windows",
                ForeColor = Color.FromArgb(0, 212, 255),
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
                Checked = true,
                Location = new Point(16, 58),
                AutoSize = true
            };

            chkDesktopShortcut = new CheckBox
            {
                Text = "Crear acceso directo en el Escritorio",
                ForeColor = Color.White,
                Checked = true,
                Location = new Point(16, 86),
                AutoSize = true
            };

            chkStartMenuShortcut = new CheckBox
            {
                Text = "Crear acceso directo en el Menú Inicio",
                ForeColor = Color.White,
                Checked = true,
                Location = new Point(16, 112),
                AutoSize = true
            };

            card.Controls.Add(lblInfo);
            card.Controls.Add(chkContextMenu);
            card.Controls.Add(chkDesktopShortcut);
            card.Controls.Add(chkStartMenuShortcut);
            Controls.Add(card);

            lblStatus = new Label
            {
                Text = "Listo para instalar DiscordP2P en 1 clic.",
                ForeColor = Color.FromArgb(203, 213, 225),
                Location = new Point(28, 250),
                Size = new Size(530, 20)
            };
            Controls.Add(lblStatus);

            progressBar = new ProgressBar
            {
                Location = new Point(26, 274),
                Size = new Size(532, 14),
                Minimum = 0,
                Maximum = 100
            };
            Controls.Add(progressBar);

            txtLog = new TextBox
            {
                Location = new Point(26, 298),
                Size = new Size(532, 96),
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
                Text = "Instalar ahora",
                Location = new Point(26, 406),
                Size = new Size(205, 38),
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
                Location = new Point(244, 406),
                Size = new Size(136, 38),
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
                Location = new Point(428, 406),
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
            chkContextMenu.Enabled = !value;
            chkDesktopShortcut.Enabled = !value;
            chkStartMenuShortcut.Enabled = !value;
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
                wc.Headers.Add("User-Agent", "DiscordP2P-Installer/1.0");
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

        private async Task RunInstallAsync()
        {
            if (busy) return;
            SetBusy(true);
            SetProgress(3);
            txtLog.Clear();

            string installDir = GetInstallDir();
            Directory.CreateDirectory(installDir);

            try
            {
                Log("Cerrando instancia previa de DiscordP2P (si existe)...");
                foreach (var p in Process.GetProcessesByName("DiscordP2P-Standalone"))
                {
                    try { p.Kill(); p.WaitForExit(2000); } catch { }
                }

                string exePath = Path.Combine(installDir, "DiscordP2P-Standalone.exe");
                Log("Descargando DiscordP2P-Standalone.exe desde GitHub Releases...");
                await DownloadFileAsync(StandaloneUrl, exePath, 6, 86);

                string desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "DiscordP2P.lnk");
                string startMenuLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "DiscordP2P.lnk");

                if (chkDesktopShortcut.Checked)
                {
                    Log("Creando acceso directo en el Escritorio...");
                    CreateShortcut(desktopLnk, exePath, "DiscordP2P — Envía archivos sin límite");
                }
                else if (File.Exists(desktopLnk))
                {
                    File.Delete(desktopLnk);
                }

                if (chkStartMenuShortcut.Checked)
                {
                    Log("Creando acceso directo en el Menú Inicio...");
                    CreateShortcut(startMenuLnk, exePath, "DiscordP2P — Envía archivos sin límite");
                }
                else if (File.Exists(startMenuLnk))
                {
                    File.Delete(startMenuLnk);
                }

                if (chkContextMenu.Checked)
                {
                    Log("Registrando clic derecho «Compartir con DiscordP2P»...");
                    RegisterContextMenu(exePath);
                }
                else
                {
                    RemoveContextMenu();
                }

                SetProgress(100);
                Log("¡Instalación completada en " + exePath + "!");

                var launch = MessageBox.Show(
                    "¡DiscordP2P instalado correctamente!\n\n¿Quieres abrirlo ahora?",
                    "DiscordP2P Instalado",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Information
                );
                if (launch == DialogResult.Yes)
                {
                    Process.Start(new ProcessStartInfo(exePath)
                    {
                        WorkingDirectory = installDir,
                        UseShellExecute = true
                    });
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
                "¿Deseas desinstalar DiscordP2P, sus accesos directos y la opción del menú clic derecho?",
                "Desinstalar DiscordP2P",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question
            );
            if (confirm != DialogResult.Yes) return;

            SetBusy(true);
            SetProgress(15);
            txtLog.Clear();

            try
            {
                Log("Cerrando DiscordP2P...");
                foreach (var p in Process.GetProcessesByName("DiscordP2P-Standalone"))
                {
                    try { p.Kill(); p.WaitForExit(2000); } catch { }
                }
                await Task.Delay(350);

                Log("Eliminando menú clic derecho y accesos directos...");
                RemoveContextMenu();
                string desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "DiscordP2P.lnk");
                string startMenuLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "DiscordP2P.lnk");
                if (File.Exists(desktopLnk)) File.Delete(desktopLnk);
                if (File.Exists(startMenuLnk)) File.Delete(startMenuLnk);

                SetProgress(70);
                string installDir = GetInstallDir();
                if (Directory.Exists(installDir))
                {
                    Log("Eliminando archivos en " + installDir + "...");
                    Directory.Delete(installDir, true);
                }

                SetProgress(100);
                Log("DiscordP2P desinstalado correctamente.");
                MessageBox.Show("DiscordP2P desinstalado correctamente.", "Desinstalación completa", MessageBoxButtons.OK, MessageBoxIcon.Information);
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
        public static void Main()
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)3072;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new InstallerForm());
        }
    }
}
