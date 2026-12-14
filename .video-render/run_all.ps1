$ErrorActionPreference = 'Continue'
$root = 'D:\Mac\project\WorldSmith\.video-render'
Set-Location $root
$log = Join-Path $root 'render.log'
function Log($s) { [IO.File]::AppendAllText($log, "$s`r`n") }
# Keep the system awake for as long as this process lives (ES_CONTINUOUS | ES_SYSTEM_REQUIRED).
Add-Type -Namespace W -Name P -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
[W.P]::SetThreadExecutionState([uint32]2147483649) | Out-Null
$env:CYCLES_GPU = 'OPTIX'

function Render-Job($outName, $zipPrefix, $fps, $spp, $total, $shots) {
    $out = Join-Path $root $outName
    New-Item -ItemType Directory -Force $out | Out-Null
    foreach ($shot in $shots) {
        $n = 0
        for ($try = 1; $try -le 4; $try++) {
            Log "=== START $outName $shot try=$try $(Get-Date -Format s) fps=$fps spp=$spp"
            & "$root\venv\Scripts\python.exe" run_anim.py -- scene.blend $out $shot $fps 1920 1080 $spp 2>&1 | ForEach-Object { "$_" } |
                Where-Object { $_ -match '^(FRAME|DEVICES|DENOISER|Error|Traceback|  File|\w+Error)' -or $_ -match 'rror|out of memory' } |
                ForEach-Object { Log $_ }
            $code = $LASTEXITCODE
            $n = (Get-ChildItem $out -Filter "${shot}_*.jpg").Count
            Log "=== END $outName $shot exit=$code frames=$n/$total $(Get-Date -Format s)"
            if ($n -ge $total) { break }
        }
        if ($n -lt $total) { Log "=== INCOMPLETE $outName $shot, stopping"; return $false }
        Compress-Archive -Path "$out\${shot}_*.jpg" -DestinationPath "$root\${zipPrefix}_$shot.zip" -Force
        Log "=== ZIPPED ${zipPrefix}_$shot.zip"
    }
    return $true
}

if (Render-Job 'frames' 'frames' 12 24 66 @('orbit','crane','bedroom','dining')) {
    Log "=== JOB12 DONE $(Get-Date -Format s)"
    if (Render-Job 'frames24' 'frames24' 24 32 131 @('living','dining','bedroom','crane','orbit')) { Log "=== JOB24 DONE $(Get-Date -Format s)" }
}
Log "=== ALL DONE $(Get-Date -Format s)"
