using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

internal static class LateUninstaller
{
    private static int Main()
    {
        var evidence = Environment.GetEnvironmentVariable("ORCA_89_EVIDENCE");
        var expected = Environment.GetEnvironmentVariable("ORCA_SORCA_EXPECTED_INSTALL_DIRECTORY");
        var inherited = Environment.GetEnvironmentVariable("ORCA_SORCA_DEFERRED_UNINSTALL_DIRECTORY");
        var original = Environment.GetEnvironmentVariable("ORCA_89_PREVIOUS_UNINSTALLER");
        var commandLine = Environment.CommandLine;
        var endOfExe = commandLine.StartsWith("\"")
            ? commandLine.IndexOf('"', 1)
            : commandLine.IndexOf(' ');
        if (endOfExe < 0 || String.IsNullOrEmpty(expected) || inherited != expected)
        {
            return 90;
        }

        // Forward the raw suffix verbatim: NSIS requires unquoted _?= as the last argument.
        var suffix = commandLine.Substring(endOfExe + 1).TrimStart();
        if (!suffix.StartsWith("/S /KEEP_APP_DATA /currentuser ") ||
            !suffix.Contains(" --updated ") ||
            !suffix.EndsWith(" _?=" + expected))
        {
            return 91;
        }
        File.WriteAllText(Path.Combine(evidence, "child-arguments.txt"), suffix + Environment.NewLine + inherited);
        var ready = Path.Combine(evidence, "late-desktop-ready.txt");
        var timer = Stopwatch.StartNew();
        while (!File.Exists(ready) && timer.ElapsedMilliseconds < 90000)
        {
            Thread.Sleep(50);
        }
        if (!File.Exists(ready))
        {
            return 92;
        }

        using (var child = Process.Start(new ProcessStartInfo(original, suffix) { UseShellExecute = false }))
        {
            if (!child.WaitForExit(30000))
            {
                return 93;
            }
            File.AppendAllText(Path.Combine(evidence, "real-child-exits.txt"), child.ExitCode + Environment.NewLine);
            return child.ExitCode;
        }
    }
}
