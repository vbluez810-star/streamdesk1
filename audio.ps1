param(
    [Parameter(Mandatory = $true)][string]$Action,
    [string]$Argument = ''
)

$ErrorActionPreference = 'Stop'

if ($Action -eq 'open-url') {
    $uri = $null
    if (-not [Uri]::TryCreate($Argument, [UriKind]::Absolute, [ref]$uri) -or
        $uri.Scheme -notin @('http', 'https') -or
        $uri.UserInfo) { throw 'Only HTTP and HTTPS URLs are allowed.' }
    Start-Process -FilePath $Argument
    exit 0
}

if ($Action -eq 'desktop') {
    $shell = New-Object -ComObject Shell.Application
    $shell.MinimizeAll()
    exit 0
}

if ($Action -eq 'lock') {
    rundll32.exe user32.dll,LockWorkStation
    exit 0
}

if ($Action -eq 'media') {
    $keys = @{ playpause = 0xB3; nexttrack = 0xB0 }
    if (-not $keys.ContainsKey($Argument)) { throw 'Invalid media command.' }
    Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class MediaKeys {
    [DllImport("user32.dll")]
    public static extern void keybd_event(byte key, byte scan, uint flags, System.UIntPtr extraInfo);
}
'@
    [MediaKeys]::keybd_event([byte]$keys[$Argument], 0, 0, [UIntPtr]::Zero)
    [MediaKeys]::keybd_event([byte]$keys[$Argument], 0, 2, [UIntPtr]::Zero)
    exit 0
}

if ($Action -eq 'get-devices') {
    $networkDevices = @()
    $bluetoothDevices = @()
    $networkError = $null
    $bluetoothError = $null

    try {
        $networkDevices = @(Get-NetNeighbor -AddressFamily IPv4 -ErrorAction Stop |
            Where-Object {
                $_.State -in @('Reachable', 'Stale', 'Delay', 'Probe') -and
                $_.LinkLayerAddress -and
                $_.LinkLayerAddress -ne '00-00-00-00-00-00' -and
                $_.IPAddress -notmatch '^(0|127|224|239)\.'
            } |
            Sort-Object InterfaceAlias, IPAddress |
            Select-Object @{
                Name = 'interface'; Expression = { $_.InterfaceAlias }
            }, @{
                Name = 'ip'; Expression = { $_.IPAddress }
            }, @{
                Name = 'mac'; Expression = { $_.LinkLayerAddress }
            }, @{
                Name = 'state'; Expression = { $_.State.ToString() }
            })
    } catch {
        $networkError = $_.Exception.Message
    }

    try {
        $bluetoothDevices = @(Get-PnpDevice -Class Bluetooth -ErrorAction Stop |
            Where-Object {
                $_.FriendlyName -and
                $_.FriendlyName -notmatch '^(Bluetooth (Radio|Device)|Microsoft Bluetooth Enumerator|Generic Bluetooth Adapter)'
            } |
            Sort-Object FriendlyName |
            Select-Object @{
                Name = 'name'; Expression = { $_.FriendlyName }
            }, @{
                Name = 'status'; Expression = { $_.Status.ToString() }
            })
    } catch {
        $bluetoothError = $_.Exception.Message
    }

    @{
        networkDevices = @($networkDevices)
        bluetoothDevices = @($bluetoothDevices)
        networkError = $networkError
        bluetoothError = $bluetoothError
    } | ConvertTo-Json -Compress -Depth 4
    exit 0
}

if ($Action -notin @('get-status', 'set-volume', 'toggle-mute')) { throw 'Unsupported action.' }

$audioType = @'
using System;
using System.Runtime.InteropServices;

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"),
 ClassInterface(ClassInterfaceType.None)]
public class MMDeviceEnumeratorComObject { }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceEnumerator
{
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
    int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice endpoint);
    int RegisterEndpointNotificationCallback(IntPtr callback);
    int UnregisterEndpointNotificationCallback(IntPtr callback);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevice
{
    int Activate(ref Guid iid, int context, IntPtr activationParams,
        [MarshalAs(UnmanagedType.IUnknown)] out object instance);
    int OpenPropertyStore(int access, out IntPtr properties);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    int GetState(out int state);
}

[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioEndpointVolume
{
    int RegisterControlChangeNotify(IntPtr notify);
    int UnregisterControlChangeNotify(IntPtr notify);
    int GetChannelCount(out uint count);
    int SetMasterVolumeLevel(float level, ref Guid context);
    int SetMasterVolumeLevelScalar(float level, ref Guid context);
    int GetMasterVolumeLevel(out float level);
    int GetMasterVolumeLevelScalar(out float level);
    int SetChannelVolumeLevel(uint channel, float level, ref Guid context);
    int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
    int GetChannelVolumeLevel(uint channel, out float level);
    int GetChannelVolumeLevelScalar(uint channel, out float level);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    int GetVolumeStepInfo(out uint step, out uint stepCount);
    int VolumeStepUp(ref Guid context);
    int VolumeStepDown(ref Guid context);
    int QueryHardwareSupport(out uint hardwareSupportMask);
    int GetVolumeRange(out float minDb, out float maxDb, out float incrementDb);
}

public static class AudioControl
{
    private static IAudioEndpointVolume GetEndpoint()
    {
        var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
        IMMDevice endpoint;
        Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 1, out endpoint));
        var iid = typeof(IAudioEndpointVolume).GUID;
        object instance;
        Marshal.ThrowExceptionForHR(endpoint.Activate(ref iid, 23, IntPtr.Zero, out instance));
        return (IAudioEndpointVolume)instance;
    }

    public static int GetVolume()
    {
        float volume;
        Marshal.ThrowExceptionForHR(GetEndpoint().GetMasterVolumeLevelScalar(out volume));
        return (int)Math.Round(volume * 100);
    }

    public static bool GetMute()
    {
        bool muted;
        Marshal.ThrowExceptionForHR(GetEndpoint().GetMute(out muted));
        return muted;
    }

    public static void SetVolume(int value)
    {
        var context = Guid.Empty;
        var endpoint = GetEndpoint();
        Marshal.ThrowExceptionForHR(endpoint.SetMasterVolumeLevelScalar(
            Math.Max(0, Math.Min(100, value)) / 100f, ref context));
        Marshal.ThrowExceptionForHR(endpoint.SetMute(value == 0, ref context));
    }

    public static bool ToggleMute()
    {
        var context = Guid.Empty;
        var endpoint = GetEndpoint();
        bool muted;
        Marshal.ThrowExceptionForHR(endpoint.GetMute(out muted));
        Marshal.ThrowExceptionForHR(endpoint.SetMute(!muted, ref context));
        return !muted;
    }
}
'@

Add-Type -TypeDefinition $audioType

if ($Action -eq 'set-volume') {
    $value = 0
    if (-not [int]::TryParse($Argument, [ref]$value)) { throw 'Invalid volume.' }
    [AudioControl]::SetVolume($value)
} elseif ($Action -eq 'toggle-mute') {
    [AudioControl]::ToggleMute().ToString().ToLowerInvariant()
} else {
    @{ volume = [AudioControl]::GetVolume(); muted = [AudioControl]::GetMute() } | ConvertTo-Json -Compress
}
