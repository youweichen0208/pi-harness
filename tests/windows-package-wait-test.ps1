$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/lib/windows-package.ps1"

# Model the runner's extractor without starting a real installer or waiting
# minutes. A 220-second upgrade must finish, a stalled process must fail.
function New-TestPackageProcess([int]$Duration, [int]$Code = 0, [bool]$Busy = $true) {
	$proc = [pscustomobject]@{
		Elapsed = 0
		Duration = $Duration
		ExitCode = $Code
		Busy = $Busy
		TotalProcessorTime = [TimeSpan]::Zero
	}
	$proc | Add-Member ScriptMethod WaitForExit {
		param([int]$Milliseconds)
		if ($Milliseconds -le 0) { throw 'Invalid wait' }
		$this.Elapsed += $Milliseconds / 1000
		if ($this.Busy) { $this.TotalProcessorTime = [TimeSpan]::FromSeconds($this.Elapsed / 2) }
		return $this.Elapsed -ge $this.Duration
	}
	$proc | Add-Member ScriptMethod Refresh {}
	return $proc
}

$slow = New-TestPackageProcess 220
Wait-PiPackageExit $slow
if ($slow.Elapsed -lt $slow.Duration) { throw 'Installer still running' }
foreach ($case in @(
	@{ Process = (New-TestPackageProcess 1 7); Error = 'exit code 7' }
	@{ Process = (New-TestPackageProcess 600 0 $false); Error = 'no CPU progress' }
	@{ Process = (New-TestPackageProcess 600); Error = 'timed out' }
)) {
	$failure = $null
	try { Wait-PiPackageExit $case.Process } catch { $failure = $_.Exception.Message }
	if ($failure -notlike "*$($case.Error)*") { throw "Expected $($case.Error), got '$failure'" }
}
Write-Host 'PASS Windows upgrade wait, nonzero exit, stall and overall deadline'
