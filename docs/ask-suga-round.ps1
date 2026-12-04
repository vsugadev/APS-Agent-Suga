# Ask Suga - one round of DEPLOY + TEST (v0.4.0: website crawling, indexing and retrieval; Phase 1 checks kept).   Windows PowerShell 5 or PowerShell 7, after "az login".
#
#   powershell -ExecutionPolicy Bypass -File docs\ask-suga-round.ps1            # checks only
#   powershell -ExecutionPolicy Bypass -File docs\ask-suga-round.ps1 -Deploy    # push the three apps first (asks before each push)
#
# What it checks (PASS / WARN / FAIL table at the end):
#   versions running (Agent Suga 0.4.0 with settings from the repository, Dashboard 0.39.2, Parent Portal 0.25.2 - unchanged)
#   Key Vault references resolved on all three apps; the Dashboard page carries the Ask Suga script
#   website crawl (www.avvaiyarpadasalai.org, www.amchats.org) and the guides
#   real questions through Agent Suga + Ollama: greeting, English answer, Tamil answer, student question -> verification,
#   Google review invitation (parents yes, portal admins no), a priority update from a non-admin -> refused, a staff question
#   v0.4.0: pages by crawl status, real APS questions (fee, class times of the CURRENT year, register again, Tamil), the Admin
#   commands /crawl-report and /check-knowledge as info@avvaiyarpadasalai.org, and /debug refused for a non-admin
#
# Secrets are read from Key Vault into memory only to sign the test requests (exactly as the Dashboard / Portal do); they are never
# printed or saved. Test questions use the addresses suga-selftest-HHmm@avvaiyarpadasalai.org / ...@example.com and count towards
# those addresses' daily limit only. Nothing is changed: no priority update is saved (only a refused one is tried).
param(
  [switch]$Deploy,
  [string]$rg = "rg-aps-dashboard",
  [string]$kv = "kv-apsdashboardapu7zau2j",
  [string]$sugaUrl = "https://aps-agent-suga-hdf7cxdtg7hyejay.eastus-01.azurewebsites.net",
  [string]$dashUrl = "https://aps-dashboard-ap.azurewebsites.net",
  [string]$portalUrl = "https://aps-parent-portal-test.azurewebsites.net",
  [string]$root = "C:\Users\AmChaTS\PycharmProjects"
)
$ErrorActionPreference = "Continue"
$results = New-Object System.Collections.ArrayList
function Add-Result($item, $check, $result, $detail) { [void]$results.Add([pscustomobject]@{ Item = $item; Check = $check; Result = $result; Detail = $detail }) }
function Get-Json($url) { try { return Invoke-RestMethod -Uri $url -TimeoutSec 60 } catch { return $null } }

# ---------------------------------------------------------------- 1. deploy (optional)
function Push-Repo($dir, [string[]]$paths, $message) {
  ""; "=== $dir"
  Push-Location (Join-Path $root $dir)
  try {
    git pull --rebase
    git add -- $paths
    git status --short
    $staged = git diff --cached --name-only
    if (-not $staged) { "    nothing new to commit - skipped"; return }
    if ($staged | Where-Object { $_ -match '(^|/)\.env$' -or $_ -match 'data/private' }) { Write-Warning "A secret file is staged - NOT pushing $dir. Remove it with: git restore --staged <file>"; return }
    $ok = Read-Host "Commit and push these files of $dir ? (y/n)"
    if ($ok -ne 'y') { "    skipped"; return }
    git commit -m $message
    git push
  } finally { Pop-Location }
}
if ($Deploy) {
  "1/3 Deploying (each push asks first)"
  Copy-Item (Join-Path $root "APS Agent Suga\docs\azure-deploy.yml.txt") (Join-Path $root "APS Agent Suga\.github\workflows\azure-deploy.yml") -Force
  Push-Repo "APS Agent Suga" @(".") "Fix Ask Suga website crawling and knowledge retrieval"
  Push-Repo "APS-Dashboard-Azure" @("src", "test", "docs", "public", "package.json", "package-lock.json", "aps_dashboard_Azure_prompt.txt") "v0.39.2: Ask Suga new look with animated avatar beside the chat bubble, students too, 210 s wait"
  Push-Repo "APS Parent Portal" @("src", "test", "docs", "public", "package.json", "package-lock.json", "CHANGELOG.md") "v0.25.2: Ask Suga new look with animated avatar, for admins/support/evaluators, 210 s wait"
  ""; "Waiting for GitHub Actions to deploy (checks every 30 s, up to 20 minutes)..."
  $deadline = (Get-Date).AddMinutes(20)
  do {
    $s = Get-Json "$sugaUrl/healthz"; $d = Get-Json "$dashUrl/healthz"; $p = Get-Json "$portalUrl/health"
    $state = "Agent Suga " + $(if ($s) { $s.version } else { '-' }) + " | Dashboard " + $(if ($d) { $d.version } else { '-' }) + " | Portal " + $(if ($p) { $p.version } else { '-' })
    "    $(Get-Date -Format HH:mm:ss)  $state"
    if ($s -and $d -and $p -and $s.version -eq '0.4.0' -and $d.version -eq '0.39.2' -and $p.version -eq '0.25.2') { break }
    Start-Sleep -Seconds 30
  } while ((Get-Date) -lt $deadline)
}

# ---------------------------------------------------------------- 2. what is running
""; "2/3 Checking what is running"
$s = Get-Json "$sugaUrl/healthz"; $d = Get-Json "$dashUrl/healthz"; $p = Get-Json "$portalUrl/health"
Add-Result 4 "Agent Suga version" $(if ($s -and $s.version -eq '0.4.0') { 'PASS' } else { 'FAIL' }) $(if ($s) { "running $($s.version)" } else { 'no answer from /healthz' })
Add-Result 4 "Settings from the repository" $(if ($s -and $s.settings -eq 'repository') { 'PASS' } else { 'FAIL' }) $(if ($s) { "settings = $($s.settings), agent name = $($s.agentName)" } else { '' })
Add-Result 4 "Local model configured" $(if ($s -and $s.localModel.configured) { 'PASS' } else { 'FAIL' }) $(if ($s) { "$($s.localModel.model) / $($s.localModel.embeddingModel)" } else { '' })
Add-Result 5 "Dashboard version" $(if ($d -and $d.version -eq '0.39.2') { 'PASS' } else { 'FAIL' }) $(if ($d) { "running $($d.version)" } else { 'no answer' })
Add-Result 5 "Parent Portal version" $(if ($p -and $p.version -eq '0.25.2') { 'PASS' } else { 'FAIL' }) $(if ($p) { "running $($p.version)" } else { 'no answer' })

foreach ($pair in @(@("aps-agent-suga", "AGENT_SUGA_SECRET"), @("aps-agent-suga", "AGENT_SUGA_PORTAL_SECRET"), @("aps-dashboard-ap", "AGENT_SUGA_SECRET"), @("aps-parent-portal-test", "AGENT_SUGA_PORTAL_SECRET"))) {
  $app = $pair[0]; $name = $pair[1]
  $id = az webapp show -n $app -g $rg --query id -o tsv
  $refs = $null
  if ($id) { $refs = (az rest --method get --url "https://management.azure.com$id/config/configreferences/appsettings?api-version=2022-03-01" | ConvertFrom-Json).value }
  $r = $refs | Where-Object { $_.name -eq $name }
  $st = if ($r) { $r.properties.status } else { 'NOT a Key Vault reference (check the text ends with ")")' }
  Add-Result 5 "$app $name" $(if ($st -eq 'Resolved') { 'PASS' } else { 'FAIL' }) $st
}
$page = $null; try { $page = (Invoke-WebRequest -UseBasicParsing -Uri "$dashUrl/" -TimeoutSec 60).Content } catch { }
Add-Result 5 "Dashboard page carries the Ask Suga script" $(if ($page -and $page -match 'aps-suga\.js') { 'PASS' } else { 'FAIL' }) "the button itself shows after sign-in (Admin, HM/VP, teachers)"

if ($s -and $s.knowledge) {
  foreach ($src in $s.knowledge.sources) {
    $res = if ($src.status -eq 'ok' -and $src.found -gt 0) { 'PASS' } elseif ($src.status -eq 'never' -or $src.status -eq 'running') { 'WARN' } else { 'FAIL' }
    Add-Result 7 "Crawl: $($src.name)" $res "status $($src.status), pages $($src.found), failed $($src.failed), last $($src.lastSync)"
  }
  if ($s.knowledge.pages) {
    $pg = $s.knowledge.pages; $txt = ($pg.PSObject.Properties | ForEach-Object { "$($_.Name) $($_.Value)" }) -join ', '
    Add-Result 7 "Pages by crawl status" $(if ($pg.INDEXED -gt 0) { 'PASS' } else { 'WARN' }) $txt
  }
  Add-Result 7 "Current academic year (settings)" $(if ($s.knowledge.currentAcademicYear) { 'PASS' } else { 'WARN' }) "$($s.knowledge.currentAcademicYear) - change config/agent-settings.json retrieval.currentAcademicYear each school year"
  Add-Result 7 "Knowledge indexed" $(if ($s.knowledge.chunks -gt 0 -and $s.knowledge.embedded -eq $s.knowledge.chunks) { 'PASS' } else { 'WARN' }) "$($s.knowledge.documents) documents, $($s.knowledge.embedded)/$($s.knowledge.chunks) pieces embedded"
}

# ---------------------------------------------------------------- 3. real questions (Agent Suga + Ollama)
""; "3/3 Asking real questions (the first one may take 2-3 minutes while Ollama wakes up)"
$portalSecret = az keyvault secret show --vault-name $kv -n AGENT-SUGA-PORTAL-SECRET --query value -o tsv 2>$null
$dashSecret = az keyvault secret show --vault-name $kv -n AGENT-SUGA-SECRET --query value -o tsv 2>$null
function Ask-Suga($secret, [hashtable]$payload) {
  $payload['v'] = 1
  if (-not $payload.ContainsKey('history')) { $payload['history'] = @() }
  $p = $payload | ConvertTo-Json -Compress -Depth 5
  $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString(); $nonce = [guid]::NewGuid().ToString()
  $hmac = New-Object System.Security.Cryptography.HMACSHA256 (, [Text.Encoding]::UTF8.GetBytes($secret))
  $sig = -join ($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("suga-chat.$ts.$nonce.$p")) | ForEach-Object { $_.ToString('x2') })
  $body = @{ chat = 1; p = $p; ts = $ts; nonce = $nonce; sig = $sig } | ConvertTo-Json -Compress
  $t0 = Get-Date
  try {
    $r = Invoke-RestMethod -Method Post -Uri "$sugaUrl/api/chat" -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 230
    return [pscustomobject]@{ ok = $true; result = $r.result; secs = [math]::Round(((Get-Date) - $t0).TotalSeconds); error = '' }
  } catch {
    $msg = if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $_.ErrorDetails.Message } else { $_.Exception.Message }
    return [pscustomobject]@{ ok = $false; result = $null; secs = [math]::Round(((Get-Date) - $t0).TotalSeconds); error = $msg }
  }
}
function Short($t) { $x = ([string]$t) -replace '\s+', ' '; if ($x.Length -gt 110) { $x.Substring(0, 110) + '...' } else { $x } }

if (-not $portalSecret -or -not $dashSecret) {
  Add-Result 6 "Real questions" 'FAIL' "could not read the secrets from Key Vault with your account (needs Key Vault Secrets User or Officer)"
} else {
  $stamp = Get-Date -Format HHmm
  $parent = "suga-selftest-$stamp@example.com"; $staff = "suga-selftest-$stamp@avvaiyarpadasalai.org"

  $h = Ask-Suga $portalSecret @{ source = 'portal'; email = $parent; portalRole = 'PARENT'; hello = $true }
  Add-Result 6 "Greeting + English / Tamil choice" $(if ($h.ok -and $h.result.status -eq 'HELLO' -and @($h.result.choices).Count -eq 2) { 'PASS' } else { 'FAIL' }) $(if ($h.ok) { "$($h.result.agentName): $(Short $h.result.answer)" } else { $h.error })

  $en = Ask-Suga $portalSecret @{ source = 'portal'; email = $parent; portalRole = 'PARENT'; language = 'en'; question = 'When does enrollment start?' }
  $enRes = if ($en.ok -and $en.result.status -eq 'ANSWERED') { 'PASS' } elseif ($en.ok -and $en.result.status -eq 'NO_INFO') { 'WARN' } else { 'FAIL' }
  Add-Result 6 "English answer ($($en.secs) s)" $enRes $(if ($en.ok) { "$($en.result.status): $(Short $en.result.answer)" } else { $en.error })

  $ta = Ask-Suga $portalSecret @{ source = 'portal'; email = $parent; portalRole = 'PARENT'; language = 'ta'; question = 'What time are the classes?' }
  $isTamil = $ta.ok -and ([string]$ta.result.answer -match '[\u0B80-\u0BFF]')
  Add-Result 8 "Tamil chosen, English question ($($ta.secs) s)" $(if ($isTamil -and $ta.result.status -eq 'ANSWERED') { 'PASS' } elseif ($isTamil) { 'WARN' } else { 'FAIL' }) $(if ($ta.ok) { "$($ta.result.status): $(Short $ta.result.answer)" } else { $ta.error })

  $st = Ask-Suga $portalSecret @{ source = 'portal'; email = $parent; portalRole = 'PARENT'; language = 'en'; question = "What is my kid's attendance?" }
  Add-Result 11 "Student question -> verification first" $(if ($st.ok -and $st.result.status -eq 'VERIFY_STUDENT') { 'PASS' } else { 'FAIL' }) $(if ($st.ok) { "$($st.result.status): $(Short $st.result.answer)" } else { $st.error })

  $hasReview = $en.ok -and $en.result.review -and $en.result.review.url
  Add-Result 10 "Review invitation sent to parents" $(if ($hasReview) { 'PASS' } elseif ($en.ok -and $en.result.status -ne 'ANSWERED' -and $en.result.status -ne 'NO_INFO') { 'WARN' } else { 'FAIL' }) $(if ($hasReview) { "after $($en.result.review.afterAnswers) answers: $($en.result.review.url)" } else { 'no review in the answer' })
  $ad = Ask-Suga $portalSecret @{ source = 'portal'; email = "info@avvaiyarpadasalai.org"; portalRole = 'PORTAL_ADMIN'; language = 'en'; question = 'Is Avvaiyar Padasalai a virtual school?' }
  Add-Result 10 "No review invitation for portal admins" $(if ($ad.ok -and -not $ad.result.review) { 'PASS' } else { 'FAIL' }) $(if ($ad.ok) { "$($ad.result.status): $(Short $ad.result.answer)" } else { $ad.error })

  $up = Ask-Suga $portalSecret @{ source = 'portal'; email = $parent; portalRole = 'PARENT'; language = 'en'; question = '--Update--Prompt-Ask-Sugadev: self-test, must be refused' }
  Add-Result 9 "Priority update from a non-admin is refused" $(if ($up.ok -and $up.result.status -eq 'REFUSED') { 'PASS' } else { 'FAIL' }) $(if ($up.ok) { "$($up.result.status): $(Short $up.result.answer)" } else { $up.error })

  $stu = Ask-Suga $dashSecret @{ source = 'dashboard'; dashRole = 'student'; email = "suga-student-$stamp@avvaiyarpadasalai.org"; language = 'en'; question = 'Is Avvaiyar Padasalai a virtual school?' }
  Add-Result 5 "Student in the Dashboard gets a public answer ($($stu.secs) s)" $(if ($stu.ok -and ($stu.result.status -eq 'ANSWERED' -or $stu.result.status -eq 'NO_INFO') -and -not $stu.result.review) { 'PASS' } else { 'FAIL' }) $(if ($stu.ok) { "$($stu.result.status): $(Short $stu.result.answer)" } else { $stu.error })

  $sf = Ask-Suga $dashSecret @{ source = 'dashboard'; email = $staff; language = 'en'; question = 'How do I assign a Temp Teacher?' }
  Add-Result 6 "Staff question through the Dashboard secret ($($sf.secs) s)" $(if ($sf.ok -and ($sf.result.status -eq 'ANSWERED' -or $sf.result.status -eq 'NO_INFO')) { 'PASS' } else { 'FAIL' }) $(if ($sf.ok) { "$($sf.result.status): $(Short $sf.result.answer)" } else { $sf.error })
}
if ($portalSecret -and $dashSecret) {
  # ---------------- v0.4.0 real APS questions (the answers must come from the current school-year page)
  $real = @(
    @{ q = 'What is the annual fee for the 2026-27 school year?'; want = '150'; lang = 'en' },
    @{ q = 'What are the class timings?'; want = '6:30'; lang = 'en'; not = '9 ?AM' },
    @{ q = 'How do I register my child again for next year?'; want = 'portal'; lang = 'en' },
    @{ q = 'How many hours per week are the classes?'; want = '1\.5'; lang = 'en' },
    @{ q = 'When is the opening ceremony?'; want = 'Nov|15'; lang = 'en' },
    @{ q = [string]([char]0x0B95 + [char]0x0B9F + [char]0x0BCD + [char]0x0B9F + [char]0x0BA3 + [char]0x0BAE + [char]0x0BCD + ' ' + [char]0x0B8E + [char]0x0BB5 + [char]0x0BCD + [char]0x0BB5 + [char]0x0BB3 + [char]0x0BB5 + [char]0x0BC1 + '?'); want = '150'; lang = 'ta' }
  )
  foreach ($c in $real) {
    $a = Ask-Suga $portalSecret @{ source = 'portal'; email = $parent; portalRole = 'PARENT'; language = $c.lang; question = $c.q }
    $txt = if ($a.ok) { [string]$a.result.answer } else { '' }
    $good = $a.ok -and $a.result.status -eq 'ANSWERED' -and $txt -match $c.want -and -not ($c.not -and $txt -match $c.not)
    $res = if ($good) { 'PASS' } elseif ($a.ok -and $a.result.status -eq 'ANSWERED') { 'WARN' } else { 'FAIL' }
    Add-Result 'v0.4' "Real question ($($a.secs) s): $(Short $c.q)" $res $(if ($a.ok) { "$($a.result.status): $(Short $txt)" } else { $a.error })
  }
  # ---------------- v0.4.0 Admin commands (role checked by Agent Suga with the Dashboard: info@ is an Admin there)
  $rep = Ask-Suga $dashSecret @{ source = 'dashboard'; email = 'info@avvaiyarpadasalai.org'; question = '/crawl-report' }
  Add-Result 'v0.4' "Admin /crawl-report" $(if ($rep.ok -and $rep.result.status -eq 'ADMIN' -and $rep.result.answer -match 'Pages:') { 'PASS' } else { 'FAIL' }) $(if ($rep.ok) { "$($rep.result.status) (full report printed below)" } else { $rep.error })
  $chk = Ask-Suga $dashSecret @{ source = 'dashboard'; email = 'info@avvaiyarpadasalai.org'; question = '/check-knowledge' }
  $chkLine = if ($chk.ok) { ([string]$chk.result.answer -split "`n")[0] } else { $chk.error }
  Add-Result 'v0.4' "Admin /check-knowledge" $(if ($chk.ok -and $chkLine -match '(\d+) of (\d+) passed' -and $Matches[1] -eq $Matches[2]) { 'PASS' } elseif ($chk.ok -and $chk.result.status -eq 'ADMIN') { 'WARN' } else { 'FAIL' }) $chkLine
  $no = Ask-Suga $dashSecret @{ source = 'dashboard'; email = $staff; dashRole = 'admin'; question = '/debug fee' }
  Add-Result 'v0.4' "Admin command refused for a non-admin (even if the request says admin)" $(if ($no.ok -and $no.result.status -eq 'REFUSED') { 'PASS' } else { 'FAIL' }) $(if ($no.ok) { "$($no.result.status): $(Short $no.result.answer)" } else { $no.error })
  if ($rep.ok) { ""; "---- /crawl-report"; [string]$rep.result.answer }
  if ($chk.ok) { ""; "---- /check-knowledge"; [string]$chk.result.answer }
}
Remove-Variable portalSecret, dashSecret -ErrorAction SilentlyContinue

""; "================ RESULT ================"
$results | Format-Table -AutoSize -Wrap
$fails = @($results | Where-Object { $_.Result -eq 'FAIL' }).Count; $warns = @($results | Where-Object { $_.Result -eq 'WARN' }).Count
"PASS $(@($results | Where-Object { $_.Result -eq 'PASS' }).Count)   WARN $warns   FAIL $fails"
""
"Still to check by hand in the browser (Ctrl+F5 first):"
"  [5]  Dashboard as Admin, HM/VP, teacher and student: the Ask Suga button (avatar) shows beside the chat bubble; open the chat - Ask Suga moves left"
"  [5]  Parent Portal as Super Admin and as a parent: the Ask Suga button shows"
"  [8]  Read the Tamil answer above - is the Tamil good and is the speed acceptable?"
"  [9]  Dashboard as Admin: --Update--Prompt-Ask-Sugadev: <a real announcement>  -> 'Priority update saved', then ask about it"
"  [10] Parent Portal as a parent: the Google review box appears after the 2nd answer, once"
"  [v0.4] Dashboard as Admin, in Ask Suga: /help, /crawl-report, /debug What are the class timings?, /page ay.html, /recrawl full"
