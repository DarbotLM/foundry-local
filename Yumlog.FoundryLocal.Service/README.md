# Yumlog Foundry Local Service

`.NET 11` host for the Windows Foundry Local SDK and model cache. The service
binds only to the private loopback endpoint `http://127.0.0.1:52495`; Yumlog
APIM exposes it publicly at `http://127.0.0.1:5118/foundry_local`.

```powershell
.\Start-YumlogFoundryLocal.ps1 -Build
```

Default model: `qwen3-0.6b`.

Verification:

```powershell
Invoke-RestMethod http://127.0.0.1:5118/foundry_local/_yumlog/health
Invoke-RestMethod http://127.0.0.1:5118/foundry_local/v1/models
```

The `Microsoft.AI.Foundry.Local` SDK remains a referenced .NET 9 native
dependency. The Yumlog-owned executable and public F# APIM host target .NET 11.
