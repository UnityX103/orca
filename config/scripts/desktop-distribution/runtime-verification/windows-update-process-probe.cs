using System;
using System.IO;
using System.Threading;

internal static class ProcessProbe
{
    private static void Main()
    {
        var stop = Environment.GetEnvironmentVariable("ORCA_PROBE_STOP_FILE");
        for (var i = 0; i < 1200 && !File.Exists(stop); i++)
        {
            Thread.Sleep(100);
        }
    }
}
