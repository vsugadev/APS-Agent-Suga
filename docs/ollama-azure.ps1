# Creates the Ollama server for Ask Suga in Azure Container Apps (PowerShell, after "az login").
# Safe to run again: anything that already exists is reused, and the script STOPS at the first error.
# What it makes, all in rg-aps-dashboard:
#   cae-aps-ollama     Container Apps environment (consumption: pay only while a replica runs)
#   apsollamaNNNNNN    storage account + file share "ollama-models" (the downloaded models survive restarts)
#   aps-ollama         the Ollama container: 4 vCPU / 8 GiB, scales to zero when idle, HTTPS only,
#                      reachable ONLY from Agent Suga's outbound IP addresses (Ollama itself has no password)
# Afterwards: docs/OLLAMA_AZURE.md steps 3-5 (download the models, set OLLAMA_BASE_URL, test).
param(
  [string]$rg = "rg-aps-dashboard",
  [string]$loc = "eastus",
  [string]$envName = "cae-aps-ollama",
  [string]$app = "aps-ollama",
  [string]$suga = "aps-agent-suga"
)
$ErrorActionPreference = "Stop"
# Windows PowerShell does not stop when az fails, so every az call goes through AzRun, which does
# (it is not called "Az": PowerShell names ignore case, so that would hide the az command itself).
function AzRun { $out = & az @args; if ($LASTEXITCODE -ne 0) { throw "az $($args[0..2] -join ' ') failed (see the error above)" }; return $out }
# Windows PowerShell 5 returns a JSON list as ONE object; the foreach hands back its items one by one.
function AzJson { $j = AzRun @args -o json; if (-not $j) { return }; $o = ($j -join "`n") | ConvertFrom-Json; foreach ($x in $o) { $x } }

"1/5 Azure CLI extension and providers (Container Apps, Log Analytics, Storage)"
AzRun extension add --name containerapp --upgrade --only-show-errors | Out-Null
foreach ($ns in "Microsoft.App", "Microsoft.OperationalInsights", "Microsoft.Storage") { AzRun provider register --namespace $ns --wait | Out-Null }

"2/5 Container Apps environment"
$envs = @(AzJson containerapp env list -g $rg) | Where-Object { $_ -and $_.name -eq $envName }
if ($envs) { "    using existing $envName" } else { AzRun containerapp env create -n $envName -g $rg -l $loc --only-show-errors | Out-Null }
$envId = AzRun containerapp env show -n $envName -g $rg --query id -o tsv

"3/5 File share for the models"
$existing = @(AzJson storage account list -g $rg) | Where-Object { $_ -and $_.name -like "apsollama*" } | Select-Object -First 1
if ($existing) { $sa = $existing.name; "    using existing storage account $sa" }
else {
  $sa = "apsollama" + (Get-Random -Minimum 100000 -Maximum 999999)
  AzRun storage account create -n $sa -g $rg -l $loc --sku Standard_LRS --kind StorageV2 --min-tls-version TLS1_2 --allow-blob-public-access false --only-show-errors | Out-Null
}
$shares = @(AzJson storage share-rm list --storage-account $sa -g $rg) | Where-Object { $_ -and $_.name -eq "ollama-models" }
if (-not $shares) { AzRun storage share-rm create --storage-account $sa -g $rg -n ollama-models --quota 30 --only-show-errors | Out-Null }
$key = AzRun storage account keys list -n $sa -g $rg --query "[0].value" -o tsv
AzRun containerapp env storage set -n $envName -g $rg --storage-name models --azure-file-account-name $sa --azure-file-account-key $key --azure-file-share-name ollama-models --access-mode ReadWrite --only-show-errors | Out-Null
Remove-Variable key

"4/5 Only Agent Suga may call Ollama"
$ips = (AzRun webapp show -n $suga -g $rg --query possibleOutboundIpAddresses -o tsv).Split(',') | Where-Object { $_ } | Sort-Object -Unique
if (-not $ips) { throw "Could not read the outbound IP addresses of $suga" }
$i = 0
$rules = ($ips | ForEach-Object { $i++; "        - name: suga-$i`n          ipAddressRange: $_/32`n          action: Allow" }) -join "`n"

"5/5 The Ollama container app"
$yaml = @"
properties:
  managedEnvironmentId: $envId
  configuration:
    ingress:
      external: true
      targetPort: 11434
      transport: http
      allowInsecure: false
      ipSecurityRestrictions:
$rules
  template:
    containers:
      - name: ollama
        image: docker.io/ollama/ollama:latest
        resources:
          cpu: 4.0
          memory: 8Gi
        env:
          - name: OLLAMA_HOST
            value: "0.0.0.0:11434"
          - name: OLLAMA_KEEP_ALIVE
            value: "30m"
        volumeMounts:
          - volumeName: models
            mountPath: /root/.ollama
    scale:
      minReplicas: 0
      maxReplicas: 1
      rules:
        - name: http
          http:
            metadata:
              concurrentRequests: "10"
    volumes:
      - name: models
        storageName: models
        storageType: AzureFile
"@
$f = Join-Path $env:TEMP "aps-ollama.yaml"
[IO.File]::WriteAllText($f, $yaml)   # UTF-8 without BOM
$apps = @(AzJson containerapp list -g $rg) | Where-Object { $_ -and $_.name -eq $app }
try {
  if ($apps) { "    updating existing $app"; AzRun containerapp update -n $app -g $rg --yaml $f --only-show-errors | Out-Null }
  else { AzRun containerapp create -n $app -g $rg --yaml $f --only-show-errors | Out-Null }
} finally { Remove-Item $f -ErrorAction SilentlyContinue }
$fqdn = AzRun containerapp show -n $app -g $rg --query properties.configuration.ingress.fqdn -o tsv
if (-not $fqdn) { throw "The app was created but has no address yet - run: az containerapp show -n $app -g $rg --query properties.configuration.ingress.fqdn -o tsv" }
""
"Done. Ollama address (for OLLAMA_BASE_URL): https://$fqdn"
"Allowed callers: $($ips.Count) Agent Suga outbound addresses. Storage account: $sa"
