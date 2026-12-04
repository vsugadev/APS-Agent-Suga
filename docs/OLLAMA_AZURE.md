# Ollama in Azure for Ask Suga (Azure Container Apps)

The App Service plan is too small to run a language model, so Ollama runs as its own **Azure Container App**:

- **4 vCPU / 8 GiB** (the largest size on the consumption plan), CPU only.
- **Scales to zero** when nobody asks anything, so Azure charges only while it runs.
- **HTTPS only**, and **only Agent Suga's outbound IP addresses may call it**. Ollama has no password of its own.
- The models live on an **Azure file share**, so they are downloaded once and survive restarts.

## Cost

These are approximate and from memory. Check the Azure pricing calculator for "Container Apps, consumption", East US.

- **Running cost:** about **$0.40–0.45 per hour** while a replica runs (4 vCPU + 8 GiB), billed per second.
- **Free each month:** the Container Apps monthly free grant covers roughly **12 hours** at this size.
- **When it runs:**
  - after each burst of questions, it stays on for about 5 minutes after the last one, then scales to zero;
  - every 6 hours, while the crawler updates the website index.
- **What to expect:** a quiet month may cost only a few dollars. Keeping it running all day, every day would cost about $300 a month, so don't set minimum replicas to 1 permanently.
- **Storage:** the file share for about 5 GB of models costs well under $1 a month.

## Speed

- **CPU only:** expect roughly 20–60 seconds per answer with `gemma3:4b`.
- **Cold start:** after a quiet spell, the first wake-up takes 1–3 minutes while the container starts and loads the model.
- **Wake-up on open:** Agent Suga v0.3.0 starts waking Ollama as soon as someone opens the chat window, so most of that wait happens while they read the greeting and choose a language. If the first question still times out, asking again works once it is awake.
- **Faster answers:** a smaller model (setting `llm.model`, e.g. `gemma3:1b` or `qwen2.5:3b`) is faster, but check its Tamil first.

## 1. Create it (once)

In PowerShell, signed in with `az login`, from the APS Agent Suga folder:

```powershell
cd "C:\Users\AmChaTS\PycharmProjects\APS Agent Suga"
powershell -ExecutionPolicy Bypass -File docs\ollama-azure.ps1
```

The script takes about 5–10 minutes. At the end it prints the address, `https://aps-ollama.<something>.eastus.azurecontainerapps.io`.

## 2. Allow Agent Suga's addresses only (already done by the script)

To check: Azure portal → `aps-ollama` → **Ingress** → **IP Security Restrictions**. You should see the `suga-1`, `suga-2`, … rules.
Add your own computer's IP there for a moment only if you want to test it directly, and remove it afterwards.

## 3. Download the models (once)

Ollama has to be running for this, so keep one replica on while the models download:

```powershell
$rg = "rg-aps-dashboard"
az containerapp update -n aps-ollama -g $rg --min-replicas 1 --only-show-errors | Out-Null
az containerapp exec -n aps-ollama -g $rg --command "ollama pull gemma3:4b"
az containerapp exec -n aps-ollama -g $rg --command "ollama pull bge-m3"
az containerapp exec -n aps-ollama -g $rg --command "ollama list"
az containerapp update -n aps-ollama -g $rg --min-replicas 0 --only-show-errors | Out-Null   # back to scale-to-zero
```

The downloads are about 3.3 GB and 1.2 GB. **Don't forget the last line**, or the replica keeps running and keeps being billed.

## 4. Point Agent Suga at it

```powershell
$fqdn = az containerapp show -n aps-ollama -g rg-aps-dashboard --query properties.configuration.ingress.fqdn -o tsv
az webapp config appsettings set -n aps-agent-suga -g rg-aps-dashboard --settings "OLLAMA_BASE_URL=https://$fqdn" --output none
az webapp restart -n aps-agent-suga -g rg-aps-dashboard
```

`OLLAMA_API_KEY` stays empty, because the IP restriction is the protection.

## 5. Test

1. Deploy Agent Suga v0.3.0 first (the version that uses Ollama).
2. Open the chat in the Parent Portal or the Dashboard, choose **English**, and ask "When does enrollment start?". The first answer may take a few minutes while the first website crawl and the cold start finish.
3. `/healthz` → `knowledge.sources` shows each website's last sync; `knowledge.embedded` should grow towards `knowledge.chunks`.
4. If Agent Suga's **Log stream** shows `[Chat] local model unavailable`, check:
   - that `aps-ollama` is running (portal → **Revisions and replicas**);
   - that `OLLAMA_BASE_URL` has no `/` at the end;
   - the IP rules: they need updating if Agent Suga's App Service plan changes, which changes its outbound addresses.

## Later

- **Pin the image:** replace `ollama/ollama:latest` with a specific version once one is tested, so an update can't change behaviour unexpectedly.
- **Busy hours:** if class-time answers are too slow, add a cron scale rule that keeps one replica on only during those hours. Each hour on costs about $0.40–0.45.
