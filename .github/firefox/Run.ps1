param([switch]$Setup,[switch]$Verify)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$vault=Join-Path $PSScriptRoot 'mozilla.dpapi'
$log=Join-Path $PSScriptRoot 'signing.log'
$env:GH_PROMPT_DISABLED='1'
$env:Path="C:\Program Files\GitHub CLI;$env:Path"
$python=(Get-Command python.exe -CommandType Application).Source
$env:VERIFY_ONLY=$null
$env:RELEASE_TAG=$null
function Invoke-Signer {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 512KB) { Move-Item $log "$log.old" -Force }
    Add-Content $log "$(Get-Date -Format s) checking stable releases"
    $output = & $python -I -B "$PSScriptRoot\sign.py" 2>&1
    if($LASTEXITCODE -ne 0){throw 'Signing check failed'}
    Add-Content $log "$(Get-Date -Format s) OK $output"
}
if($Setup){
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $form=New-Object Windows.Forms.Form
    $form.Text='Save My SSD - Mozilla / Windows'
    $form.ClientSize=[Drawing.Size]::new(535,245)
    $form.StartPosition='CenterScreen'
    $form.AutoScaleMode='Dpi'
    function Add-Label($title,$y){
      $label=New-Object Windows.Forms.Label
      $label.Text=$title
      $label.SetBounds(14,$y,505,22)
      $form.Controls.Add($label)
    }
    Add-Label '0disoft/save-my-ssd | Local Windows user encryption (DPAPI)' 12
    Add-Label 'JWT issuer' 42
    Add-Label 'JWT secret' 105
    $a=New-Object Windows.Forms.TextBox
    $b=New-Object Windows.Forms.TextBox
    $a.SetBounds(14,65,495,28)
    $b.SetBounds(14,128,495,28)
    $a.UseSystemPasswordChar=$true
    $b.UseSystemPasswordChar=$true
    $btn=New-Object Windows.Forms.Button
    $btn.SetBounds(246,179,262,40)
    $btn.Text='Verify and save on this PC'
    $form.Controls.AddRange(@($a,$b,$btn))
    $btn.add_Click({
      if(!$a.Text.Trim() -or !$b.Text.Trim()){return}
      $btn.Enabled=$false
      $btn.Text='Verifying v1.78.0 ...'
      $form.Refresh()
      try {
        $env:AMO_JWT_ISSUER=$a.Text.Trim()
        $env:AMO_JWT_SECRET=$b.Text.Trim()
        $env:VERIFY_ONLY='true'
        $env:RELEASE_TAG='v1.78.0'
        Invoke-Signer
        $data=[Text.Encoding]::UTF8.GetBytes(($env:AMO_JWT_ISSUER+"|"+$env:AMO_JWT_SECRET))
        $protected=[Security.Cryptography.ProtectedData]::Protect($data,$null,'CurrentUser')
        [IO.File]::WriteAllBytes("$vault.new",$protected)
        Move-Item -LiteralPath "$vault.new" -Destination $vault -Force
        $a.Clear();$b.Clear()
        [void][Windows.Forms.MessageBox]::Show('Verified and saved locally.')
        $form.Close()
      } catch {
        [void][Windows.Forms.MessageBox]::Show('Verification failed. Check the key, network or signing log.')
      } finally {
        $env:AMO_JWT_ISSUER=$env:AMO_JWT_SECRET=$null
        $btn.Text='Verify and save on this PC'
        $btn.Enabled=$true
      }
    })
    $form.Add_Shown({$form.Activate()})
    [void]$form.ShowDialog()
    $form.Dispose()
    exit
}
try {
  if(Test-Path $vault){
    $bytes=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($vault),$null,'CurrentUser')
    $env:AMO_JWT_ISSUER,$env:AMO_JWT_SECRET=[Text.Encoding]::UTF8.GetString($bytes).Split('|',2)
  }
  if($Verify){$env:VERIFY_ONLY='true';$env:RELEASE_TAG='v1.78.0'}
  Invoke-Signer
} catch {
  Add-Content $log "$(Get-Date -Format s) Failed: $($_.Exception.Message)"
  exit 1
} finally {
  $env:AMO_JWT_ISSUER=$env:AMO_JWT_SECRET=$null
}
