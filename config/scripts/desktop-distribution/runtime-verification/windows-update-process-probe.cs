using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

internal static class ProcessProbe
{
    private static void Main()
    {
        var stop = Environment.GetEnvironmentVariable("ORCA_PROBE_STOP_FILE");
        var target = Environment.GetEnvironmentVariable("ORCA_PROBE_LOCK_FILE");
        using (var handle = target == null ? null : File.Open(target, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            var ready = Environment.GetEnvironmentVariable("ORCA_PROBE_READY_FILE");
            if (ready != null)
            {
                File.WriteAllText(ready, Process.GetCurrentProcess().Id.ToString());
            }
            for (var i = 0; i < 1200 && !File.Exists(stop); i++)
            {
                Thread.Sleep(100);
            }
        }
    }
}
