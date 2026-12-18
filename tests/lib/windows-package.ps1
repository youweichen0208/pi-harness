# A cold portable extraction can take almost three minutes on the Windows
# runner. An upgrade also has to run the previous uninstaller first.
$piPackageTimeoutSeconds = 480

function Wait-PiPackageExit($Process, [string]$Name = 'Windows package') {
	$lastCpu = [TimeSpan]::Zero
	$idle = 0
	for ($seconds = 30; -not $Process.WaitForExit(30000); $seconds += 30) {
		$Process.Refresh()
		try { $cpu = $Process.TotalProcessorTime } catch {
			if ($Process.HasExited) { break }
			throw
		}
		if ($cpu -gt $lastCpu) { $idle = 0 } else { $idle += 30 }
		$lastCpu = $cpu
		Write-Host "$Name running for $seconds s, CPU $cpu"
		if ($idle -ge 180) { throw "$Name made no CPU progress for $idle s" }
		if ($seconds -ge $piPackageTimeoutSeconds) { throw "$Name timed out after $seconds s" }
	}
	if ($Process.ExitCode -ne 0) { throw "$Name failed with exit code $($Process.ExitCode)" }
	Write-Host "$Name completed successfully"
}
