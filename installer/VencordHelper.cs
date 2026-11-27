using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace DiscordP2PHelper
{
    internal static class Program
    {
        private static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);
        private static readonly string[] DiscordFlavors = { "Discord", "DiscordPTB", "DiscordCanary" };
        private static readonly StringBuilder LogBuffer = new StringBuilder();

        private static int Main(string[] args)
        {
            string action = null;
            string arg1 = null;
            string arg2 = null;
            string testLocalAppData = null;
            string testAppData = null;

            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (a == "--inject" && i + 1 < args.Length) { action = "inject-dir"; arg1 = args[++i]; }
                else if (a == "--inject-mode" && i + 2 < args.Length) { action = "inject-mode"; arg1 = args[++i]; arg2 = args[++i]; }
                else if (a == "--restart-discord" && i + 1 < args.Length) { action = "restart-dir"; arg1 = args[++i]; }
                else if (a == "--restart-discord-auto" && i + 1 < args.Length) { action = "restart-auto"; arg1 = args[++i]; }
                else if (a == "--detect-existing") { action = "detect"; }
                else if (a == "--uninject") { action = "uninject"; }
                else if (a == "--kill-standalone") { action = "kill-standalone"; }
                else if (a == "--test-localappdata" && i + 1 < args.Length) { testLocalAppData = args[++i]; }
                else if (a == "--test-appdata" && i + 1 < args.Length) { testAppData = args[++i]; }
            }

            string localAppData = testLocalAppData ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string appData = testAppData ?? Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            bool isTest = testLocalAppData != null || testAppData != null;

            try
            {
                if (action == "kill-standalone")
                {
                    KillProcesses(new[] { "DiscordP2P-Standalone" });
                    return 0;
                }
                if (action == "detect")
                {
                    string detected = DetectExistingClientMod(localAppData, appData);
                    Console.WriteLine("DETECTED=" + (detected ?? "none"));
                    return detected == "equicord" ? 11 : (detected == "vencord" ? 10 : 0);
                }
                if (action == "inject-dir")
                {
                    string settingsFolder = GuessSettingsFolderFromPath(arg1);
                    return RunInject(arg1, settingsFolder, localAppData, appData, isTest, forceCanonical: false);
                }
                if (action == "inject-mode")
                {
                    return RunInjectByMode(arg1, arg2, localAppData, appData, isTest, forceCanonical: false);
                }
                if (action == "restart-dir")
                {
                    string settingsFolder = GuessSettingsFolderFromPath(arg1);
                    return RunRestartDiscord(arg1, settingsFolder, localAppData, appData, isTest);
                }
                if (action == "restart-auto")
                {
                    string activeMode = ReadActiveMode(localAppData) ?? "vencord";
                    string distDir, settingsFolder;
                    if (!ResolveModeBundle(activeMode, arg1, localAppData, appData, out distDir, out settingsFolder))
                    {
                        Log("No se pudo resolver el bundle para el modo activo: " + activeMode);
                        return 4;
                    }
                    return RunRestartDiscord(distDir, settingsFolder, localAppData, appData, isTest);
                }
                if (action == "uninject")
                {
                    return RunUninject(localAppData, isTest);
                }

                Log("Uso: DiscordP2P-VencordHelper.exe --inject-mode <vencord|equicord|minimal|existing> <bundlesRoot> | --restart-discord-auto <bundlesRoot> | --uninject | --kill-standalone");
                return 1;
            }
            catch (Exception ex)
            {
                Log("FATAL: " + ex);
                return 2;
            }
            finally
            {
                FlushLog(localAppData);
            }
        }

        private static void Log(string msg)
        {
            string line = "[" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "] " + msg;
            LogBuffer.AppendLine(line);
            try { Console.WriteLine(line); } catch { }
        }

        private static void FlushLog(string localAppData)
        {
            try
            {
                string logDir = Path.Combine(localAppData, "DiscordP2P");
                Directory.CreateDirectory(logDir);
                File.AppendAllText(Path.Combine(logDir, "vencord-install.log"), LogBuffer.ToString(), Utf8NoBom);
            }
            catch { }
        }

        private static string GuessSettingsFolderFromPath(string path)
        {
            if (!string.IsNullOrEmpty(path) && path.IndexOf("equicord", StringComparison.OrdinalIgnoreCase) >= 0)
                return "Equicord";
            return "Vencord";
        }

        private static void SaveActiveMode(string localAppData, string resolvedMode)
        {
            try
            {
                string dir = Path.Combine(localAppData, "DiscordP2P");
                Directory.CreateDirectory(dir);
                File.WriteAllText(Path.Combine(dir, "active-mode.txt"), resolvedMode, Utf8NoBom);
            }
            catch { }
        }

        private static string ReadActiveMode(string localAppData)
        {
            try
            {
                string p = Path.Combine(localAppData, "DiscordP2P", "active-mode.txt");
                if (File.Exists(p)) return File.ReadAllText(p, Utf8NoBom).Trim().ToLowerInvariant();
            }
            catch { }
            return null;
        }

        private static string InspectShimModType(string resDir)
        {
            string[] candidates = { Path.Combine(resDir, "app", "index.js"), Path.Combine(resDir, "app.asar") };
            foreach (string c in candidates)
            {
                try
                {
                    if (!File.Exists(c)) continue;
                    if (new FileInfo(c).Length > 64 * 1024) continue;
                    string txt = File.ReadAllText(c, Encoding.UTF8);
                    if (txt.IndexOf("equicord", StringComparison.OrdinalIgnoreCase) >= 0) return "equicord";
                    if (txt.IndexOf("vencord", StringComparison.OrdinalIgnoreCase) >= 0) return "vencord";
                }
                catch { }
            }
            return null;
        }

        private static string DetectExistingClientMod(string localAppData, string appData)
        {
            // 1. Check active Discord injection first (most authoritative)
            var installs = FindDiscordInstalls(localAppData);
            foreach (var inst in installs)
            {
                string active = InspectShimModType(inst.ResourcesDir);
                if (active != null) return active;
            }

            // 2. Fallback: check existing settings folders in %APPDATA%
            bool hasEquicordSettings = File.Exists(Path.Combine(appData, "Equicord", "settings", "settings.json"))
                                       || Directory.Exists(Path.Combine(appData, "Equicord"));
            bool hasVencordSettings = File.Exists(Path.Combine(appData, "Vencord", "settings", "settings.json"))
                                      || Directory.Exists(Path.Combine(appData, "Vencord"));

            if (hasEquicordSettings && !hasVencordSettings) return "equicord";
            if (hasVencordSettings) return "vencord";
            if (hasEquicordSettings) return "equicord";
            return null;
        }

        private static bool ResolveModeBundle(string requestedMode, string bundlesRoot, string localAppData, string appData, out string distDir, out string settingsFolder)
        {
            distDir = null;
            settingsFolder = "Vencord";
            string mode = (requestedMode ?? "vencord").Trim().ToLowerInvariant();

            if (mode == "existing")
            {
                string detected = DetectExistingClientMod(localAppData, appData);
                if (detected == "equicord")
                {
                    mode = "equicord";
                    Log("Auto-detectado Equicord instalado -> se añadirá DiscordP2P manteniendo tus plugins y ajustes de Equicord.");
                }
                else if (detected == "vencord")
                {
                    mode = "vencord";
                    Log("Auto-detectado Vencord instalado -> se añadirá DiscordP2P manteniendo tus plugins y ajustes de Vencord.");
                }
                else
                {
                    // Fallback gracefully to Vencord if neither was previously installed
                    mode = "vencord";
                    Log("No se detectó Vencord ni Equicord previo -> aplicando Vencord + DiscordP2P.");
                }
            }

            if (mode == "equicord")
            {
                distDir = Path.Combine(bundlesRoot, "equicord-dist");
                settingsFolder = "Equicord";
                SaveActiveMode(localAppData, "equicord");
                return true;
            }
            if (mode == "minimal")
            {
                distDir = Path.Combine(bundlesRoot, "minimal-dist");
                settingsFolder = "Vencord";
                SaveActiveMode(localAppData, "minimal");
                return true;
            }
            if (mode == "vencord")
            {
                distDir = Path.Combine(bundlesRoot, "vencord-dist");
                settingsFolder = "Vencord";
                SaveActiveMode(localAppData, "vencord");
                return true;
            }

            return false;
        }

        private static int RunInjectByMode(string requestedMode, string bundlesRoot, string localAppData, string appData, bool isTest, bool forceCanonical)
        {
            string distDir, settingsFolder;
            if (!ResolveModeBundle(requestedMode, bundlesRoot, localAppData, appData, out distDir, out settingsFolder))
            {
                Log("Modo desconocido: " + requestedMode);
                return 4;
            }
            return RunInject(distDir, settingsFolder, localAppData, appData, isTest, forceCanonical);
        }

        private static int[] ParseVersionParts(string appDirName)
        {
            string v = Path.GetFileName(appDirName) ?? "";
            if (v.StartsWith("app-", StringComparison.OrdinalIgnoreCase)) v = v.Substring(4);
            string[] parts = v.Split('.');
            int[] nums = new int[parts.Length];
            for (int i = 0; i < parts.Length; i++)
            {
                int n;
                int.TryParse(parts[i], out n);
                nums[i] = n;
            }
            return nums;
        }

        private static int CompareAppDirs(string a, string b)
        {
            int[] va = ParseVersionParts(a);
            int[] vb = ParseVersionParts(b);
            int len = Math.Max(va.Length, vb.Length);
            for (int i = 0; i < len; i++)
            {
                int na = i < va.Length ? va[i] : 0;
                int nb = i < vb.Length ? vb[i] : 0;
                if (na != nb) return na.CompareTo(nb);
            }
            return string.Compare(a, b, StringComparison.OrdinalIgnoreCase);
        }

        private class DiscordInstall
        {
            public string Flavor;
            public string RootDir;
            public string ResourcesDir;
            public string UpdateExe;
            public string ExeName;
        }

        private static List<DiscordInstall> FindDiscordInstalls(string localAppData)
        {
            var list = new List<DiscordInstall>();
            foreach (string flavor in DiscordFlavors)
            {
                string root = Path.Combine(localAppData, flavor);
                if (!Directory.Exists(root)) continue;
                string[] appDirs = Directory.GetDirectories(root, "app-*");
                if (appDirs.Length == 0) continue;
                Array.Sort(appDirs, CompareAppDirs);
                string latestApp = appDirs[appDirs.Length - 1];
                string res = Path.Combine(latestApp, "resources");
                if (!Directory.Exists(res)) continue;
                list.Add(new DiscordInstall
                {
                    Flavor = flavor,
                    RootDir = root,
                    ResourcesDir = res,
                    UpdateExe = Path.Combine(root, "Update.exe"),
                    ExeName = flavor + ".exe"
                });
            }
            return list;
        }

        private static bool IsProcessRunning(string procName)
        {
            try { return Process.GetProcessesByName(procName).Length > 0; }
            catch { return false; }
        }

        private static void KillProcesses(IEnumerable<string> names)
        {
            foreach (string name in names)
            {
                try
                {
                    foreach (var p in Process.GetProcessesByName(name))
                    {
                        try
                        {
                            p.Kill();
                            p.WaitForExit(3000);
                        }
                        catch { }
                    }
                }
                catch { }
            }
        }

        private static void ValidateDistBundle(string distDir)
        {
            if (string.IsNullOrEmpty(distDir) || !Directory.Exists(distDir))
                throw new DirectoryNotFoundException("No se encontró la carpeta del bundle: " + distDir);

            string[] required = { "patcher.js", "preload.js", "renderer.js", "renderer.css" };
            foreach (string f in required)
            {
                string full = Path.Combine(distDir, f);
                if (!File.Exists(full))
                    throw new FileNotFoundException("Falta archivo crítico en el bundle: " + full);
            }

            string renderer = File.ReadAllText(Path.Combine(distDir, "renderer.js"), Utf8NoBom);
            if (!renderer.Contains("DiscordP2P"))
                throw new InvalidDataException("renderer.js no contiene el plugin DiscordP2P.");

            Log("Bundle verificado correctamente en: " + distDir);
        }

        private static string BuildIndexJs(string patcherJsPath)
        {
            string escaped = patcherJsPath.Replace("\\", "\\\\").Replace("\"", "\\\"");
            return "require(\"" + escaped + "\")";
        }

        private static readonly string PackageJsonText = "{\n\t\"name\": \"discord\",\n\t\"main\": \"index.js\"\n}";

        private static void WriteVencordShimAsar(string asarPath, string patcherJsPath)
        {
            byte[] indexBytes = Utf8NoBom.GetBytes(BuildIndexJs(patcherJsPath));
            byte[] pkgBytes = Utf8NoBom.GetBytes(PackageJsonText);

            string headerJson = "{\"files\":{\"index.js\":{\"size\":" + indexBytes.Length +
                                ",\"offset\":\"0\"},\"package.json\":{\"size\":" + pkgBytes.Length +
                                ",\"offset\":\"" + indexBytes.Length + "\"}}}";
            byte[] headerBytes = Utf8NoBom.GetBytes(headerJson);

            int pad = (4 - (headerBytes.Length % 4)) % 4;
            int alignedHeaderLen = headerBytes.Length + pad;

            using (var fs = new FileStream(asarPath, FileMode.Create, FileAccess.Write, FileShare.None))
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

        private static void WriteAppFolderShim(string appDir, string patcherJsPath)
        {
            Directory.CreateDirectory(appDir);
            File.WriteAllText(Path.Combine(appDir, "index.js"), BuildIndexJs(patcherJsPath), Utf8NoBom);
            File.WriteAllText(Path.Combine(appDir, "package.json"), PackageJsonText, Utf8NoBom);
        }

        private static void SafeDeleteDirectory(string dir)
        {
            if (!Directory.Exists(dir)) return;
            try
            {
                Directory.Delete(dir, true);
            }
            catch (Exception ex)
            {
                Log("Aviso al eliminar carpeta " + dir + ": " + ex.Message);
            }
        }

        private static bool IsRealDiscordAsar(string path)
        {
            if (!File.Exists(path)) return false;
            try { return new FileInfo(path).Length > 50 * 1024; }
            catch { return false; }
        }

        private static void PatchOneInstall(DiscordInstall inst, string patcherJs, bool isTest, bool forceCanonical)
        {
            string resDir = inst.ResourcesDir;
            string appDir = Path.Combine(resDir, "app");
            string appAsar = Path.Combine(resDir, "app.asar");
            string origAsar = Path.Combine(resDir, "_app.asar");

            bool running = !isTest && IsProcessRunning(inst.Flavor);
            if (forceCanonical && running)
            {
                Log("Cerrando " + inst.Flavor + " para parcheo canónico...");
                KillProcesses(new[] { inst.Flavor });
                Thread.Sleep(1200);
                running = false;
            }

            if (!File.Exists(origAsar) && running)
            {
                SafeDeleteDirectory(appDir);
                WriteAppFolderShim(appDir, patcherJs);
                Log("Inyectado en caliente (resources\\app) para " + inst.Flavor + " en: " + resDir + " (se activará en el próximo reinicio)");
                return;
            }

            SafeDeleteDirectory(appDir);

            try
            {
                if (Directory.Exists(appAsar))
                {
                    Directory.Delete(appAsar, true);
                }

                if (!File.Exists(origAsar) && IsRealDiscordAsar(appAsar))
                {
                    File.Move(appAsar, origAsar);
                }

                WriteVencordShimAsar(appAsar, patcherJs);
                Log("Inyectado canónicamente (app.asar + _app.asar) para " + inst.Flavor + " en: " + resDir);
            }
            catch (IOException ioEx)
            {
                Log("Archivo bloqueado por " + inst.Flavor + " (" + ioEx.Message + ").");
                if (!File.Exists(origAsar))
                {
                    WriteAppFolderShim(appDir, patcherJs);
                    Log("Fallback aplicado (resources\\app) en: " + resDir);
                    return;
                }

                if (!isTest)
                {
                    Log("Cerrando " + inst.Flavor + " para reemplazar inyección previa...");
                    KillProcesses(new[] { inst.Flavor });
                    Thread.Sleep(1400);
                }
                SafeDeleteDirectory(appDir);
                if (Directory.Exists(appAsar)) Directory.Delete(appAsar, true);
                WriteVencordShimAsar(appAsar, patcherJs);
                Log("Reemplazada inyección previa en: " + resDir);
            }
        }

        private static void EnsureDiscordP2PEnabledInSettings(string appData, string modFolderName)
        {
            string settingsDir = Path.Combine(appData, modFolderName, "settings");
            string settingsPath = Path.Combine(settingsDir, "settings.json");
            Directory.CreateDirectory(settingsDir);

            if (!File.Exists(settingsPath))
            {
                string fresh = "{\n  \"autoUpdate\": false,\n  \"autoUpdateNotification\": false,\n  \"plugins\": {\n    \"DiscordP2P\": {\n      \"enabled\": true\n    }\n  }\n}\n";
                File.WriteAllText(settingsPath, fresh, Utf8NoBom);
                Log("Creado " + modFolderName + "/settings/settings.json (UTF-8 sin BOM) con DiscordP2P habilitado.");
                return;
            }

            string raw = File.ReadAllText(settingsPath, Encoding.UTF8).TrimStart('\uFEFF').Trim();
            if (string.IsNullOrEmpty(raw) || !raw.StartsWith("{"))
            {
                string fresh = "{\n  \"autoUpdate\": false,\n  \"autoUpdateNotification\": false,\n  \"plugins\": {\n    \"DiscordP2P\": {\n      \"enabled\": true\n    }\n  }\n}\n";
                File.WriteAllText(settingsPath, fresh, Utf8NoBom);
                Log("Regenerado " + modFolderName + "/settings/settings.json con DiscordP2P habilitado.");
                return;
            }

            if (Regex.IsMatch(raw, "\"autoUpdate\"\\s*:\\s*true"))
            {
                raw = Regex.Replace(raw, "(\"autoUpdate\"\\s*:\\s*)true", "${1}false");
            }

            if (Regex.IsMatch(raw, "\"DiscordP2P\"\\s*:"))
            {
                raw = Regex.Replace(
                    raw,
                    "(\"DiscordP2P\"\\s*:\\s*\\{[^{}]*?\"enabled\"\\s*:\\s*)false",
                    "${1}true",
                    RegexOptions.Singleline
                );
                raw = Regex.Replace(
                    raw,
                    "(\"DiscordP2P\"\\s*:\\s*\\{)\\s*(\\})",
                    "${1}\n      \"enabled\": true\n    ${2}",
                    RegexOptions.Singleline
                );
            }
            else if (Regex.IsMatch(raw, "\"plugins\"\\s*:\\s*\\{"))
            {
                if (Regex.IsMatch(raw, "\"plugins\"\\s*:\\s*\\{\\s*\\}", RegexOptions.Singleline))
                {
                    raw = Regex.Replace(
                        raw,
                        "(\"plugins\"\\s*:\\s*\\{)\\s*(\\})",
                        "${1}\n    \"DiscordP2P\": {\n      \"enabled\": true\n    }\n  ${2}",
                        RegexOptions.Singleline
                    );
                }
                else
                {
                    raw = Regex.Replace(
                        raw,
                        "(\"plugins\"\\s*:\\s*\\{)",
                        "${1}\n    \"DiscordP2P\": {\n      \"enabled\": true\n    },",
                        RegexOptions.Singleline
                    );
                }
            }
            else
            {
                int lastBrace = raw.LastIndexOf('}');
                if (lastBrace > 0)
                {
                    string before = raw.Substring(0, lastBrace).TrimEnd();
                    string sep = before.EndsWith("{") ? "\n" : ",\n";
                    raw = before + sep + "  \"plugins\": {\n    \"DiscordP2P\": {\n      \"enabled\": true\n    }\n  }\n}\n";
                }
            }

            File.WriteAllText(settingsPath, raw + "\n", Utf8NoBom);
            Log("Actualizado " + modFolderName + "/settings/settings.json (UTF-8 sin BOM): DiscordP2P enabled=true, autoUpdate=false.");
        }

        private static int RunInject(string distDir, string settingsFolder, string localAppData, string appData, bool isTest, bool forceCanonical)
        {
            string fullDist = Path.GetFullPath(distDir);
            ValidateDistBundle(fullDist);

            string patcherJs = Path.Combine(fullDist, "patcher.js");
            var installs = FindDiscordInstalls(localAppData);
            if (installs.Count == 0)
            {
                Log("No se encontró ninguna instalación de Discord en: " + localAppData);
                return 3;
            }

            foreach (var inst in installs)
            {
                PatchOneInstall(inst, patcherJs, isTest, forceCanonical);
            }

            EnsureDiscordP2PEnabledInSettings(appData, settingsFolder);
            Log("Inyección completada en " + installs.Count + " instalación(es) de Discord (" + settingsFolder + ").");
            return 0;
        }

        private static int RunRestartDiscord(string distDir, string settingsFolder, string localAppData, string appData, bool isTest)
        {
            var installs = FindDiscordInstalls(localAppData);
            var runningFlavors = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            if (!isTest)
            {
                foreach (string flavor in DiscordFlavors)
                {
                    if (IsProcessRunning(flavor)) runningFlavors.Add(flavor);
                }
                Log("Cerrando procesos de Discord para reiniciar...");
                KillProcesses(DiscordFlavors);
                Thread.Sleep(1500);
            }

            int injectResult = RunInject(distDir, settingsFolder, localAppData, appData, isTest, forceCanonical: true);

            if (!isTest)
            {
                bool launchedAny = false;
                foreach (var inst in installs)
                {
                    if (runningFlavors.Count == 0 || runningFlavors.Contains(inst.Flavor))
                    {
                        if (File.Exists(inst.UpdateExe))
                        {
                            Log("Iniciando " + inst.Flavor + " mediante Update.exe...");
                            Process.Start(new ProcessStartInfo(inst.UpdateExe, "--processStart " + inst.ExeName)
                            {
                                UseShellExecute = true
                            });
                            launchedAny = true;
                            if (runningFlavors.Count == 0) break;
                        }
                    }
                }
                if (!launchedAny) Log("No se encontró Update.exe para relanzar Discord.");
            }

            return injectResult;
        }

        private static bool FileReferencesDiscordP2P(string path)
        {
            try
            {
                if (!File.Exists(path)) return false;
                if (new FileInfo(path).Length > 64 * 1024) return false;
                string txt = File.ReadAllText(path, Encoding.UTF8);
                return txt.IndexOf("DiscordP2P", StringComparison.OrdinalIgnoreCase) >= 0;
            }
            catch { return false; }
        }

        private static int RunUninject(string localAppData, bool isTest)
        {
            var installs = FindDiscordInstalls(localAppData);
            if (!isTest)
            {
                KillProcesses(DiscordFlavors);
                Thread.Sleep(1000);
            }

            foreach (var inst in installs)
            {
                string resDir = inst.ResourcesDir;
                string appDir = Path.Combine(resDir, "app");
                string appIndex = Path.Combine(appDir, "index.js");
                string appAsar = Path.Combine(resDir, "app.asar");
                string origAsar = Path.Combine(resDir, "_app.asar");

                if (Directory.Exists(appDir) && FileReferencesDiscordP2P(appIndex))
                {
                    SafeDeleteDirectory(appDir);
                    Log("Eliminada inyección resources\\app en: " + resDir);
                }

                if (File.Exists(origAsar) && FileReferencesDiscordP2P(appAsar))
                {
                    try
                    {
                        if (File.Exists(appAsar)) File.Delete(appAsar);
                        else if (Directory.Exists(appAsar)) Directory.Delete(appAsar, true);
                        File.Move(origAsar, appAsar);
                        Log("Restaurado app.asar original en: " + resDir);
                    }
                    catch (Exception ex)
                    {
                        Log("Error al restaurar app.asar en " + resDir + ": " + ex.Message);
                    }
                }
            }

            return 0;
        }
    }
}
