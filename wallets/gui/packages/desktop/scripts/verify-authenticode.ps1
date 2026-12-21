<#
.SYNOPSIS
  Verify the Authenticode signatures of the Windows artifacts (installer and portable executable)
  after they were signed. Runs on Windows; uses the platform's own
  verifier (Get-AuthenticodeSignature), i.e. the chain Windows itself will evaluate.

.PARAMETER Dir
  Directory holding the *.exe files to check (every .exe in it is checked).
.PARAMETER ExpectedSubject
  Optional substring the signer certificate's Subject must contain (for example the publisher CN).

  Every file must have Status = Valid, a signer certificate and a timestamp (counter-signature);
  otherwise the script exits 1 after listing all files.
#>
param(
  [Parameter(Mandatory = $true)][string]$Dir,
  [string]$ExpectedSubject = ''
)

$ErrorActionPreference = 'Stop'
$files = Get-ChildItem -Path $Dir -Filter *.exe -File
if ($files.Count -eq 0) {
  Write-Error "no .exe under $Dir"
  exit 1
}
$failed = 0
foreach ($f in $files) {
  $sig = Get-AuthenticodeSignature -FilePath $f.FullName
  $subject = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { '(none)' }
  $thumb = if ($sig.SignerCertificate) { $sig.SignerCertificate.Thumbprint } else { '' }
  $ts = if ($sig.TimeStamperCertificate) { $sig.TimeStamperCertificate.Subject } else { '(no timestamp)' }
  Write-Host ("{0}: status={1} signer={2} thumbprint={3} timestamp={4}" -f $f.Name, $sig.Status, $subject, $thumb, $ts)
  $ok = $true
  if ($sig.Status -ne 'Valid') { Write-Host "  FAIL: status is $($sig.Status): $($sig.StatusMessage)"; $ok = $false }
  if (-not $sig.SignerCertificate) { Write-Host '  FAIL: no signer certificate'; $ok = $false }
  if (-not $sig.TimeStamperCertificate) { Write-Host '  FAIL: no RFC 3161 timestamp (the signature would expire with the certificate)'; $ok = $false }
  if ($ExpectedSubject -ne '' -and $subject -notlike "*$ExpectedSubject*") { Write-Host "  FAIL: signer subject does not contain '$ExpectedSubject'"; $ok = $false }
  if (-not $ok) { $failed++ }
}
if ($failed -gt 0) {
  Write-Error "$failed of $($files.Count) file(s) failed Authenticode verification"
  exit 1
}
Write-Host "all $($files.Count) file(s) carry a valid, timestamped Authenticode signature"
