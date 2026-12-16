# Rebuilds media.exe from media.cs with the .NET Framework compiler that ships with Windows.
$ErrorActionPreference = 'Stop'
$fw = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
$facade = Get-ChildItem "${env:ProgramFiles(x86)}\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.*\Facades\System.Runtime.dll" -ErrorAction SilentlyContinue | Select-Object -Last 1
$cscArgs = @('/nologo', '/optimize+', '/target:winexe', "/out:$PSScriptRoot\media.exe",
  "/r:$fw\System.Runtime.WindowsRuntime.dll", "/r:$fw\Microsoft.CSharp.dll", "/r:$fw\System.Core.dll")
if ($facade) { $cscArgs += "/r:$($facade.FullName)" } else { $cscArgs += "/r:$fw\System.Runtime.dll" }
$cscArgs += "$PSScriptRoot\media.cs"
& "$fw\csc.exe" @cscArgs
if ($LASTEXITCODE -ne 0) { throw "csc failed ($LASTEXITCODE)" }
Write-Host 'media.exe built'
