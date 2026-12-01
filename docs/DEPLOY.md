# Deploying Briefly on free tiers

Briefly runs on three free services:

| Part | Service | What it holds |
|---|---|---|
| Frontend (Next.js) | **Vercel** Hobby | The website |
| API (FastAPI, Docker) | **Render** free web service | Sign-in, uploads, questions; the embedding model runs here |
| Database and files | **Supabase** free | Postgres with pgvector, and the PDFs in Storage |

Do the steps in this order: Supabase → Render → Vercel → back to Render for one setting → GitHub for the keep-alive. Allow about 30 minutes.

Before you start you need a GitHub account with this repository, and a Groq API key (https://console.groq.com/keys).

---

## 1. Supabase (database and file storage)

### 1.1 Create the project
1. Go to https://supabase.com/dashboard and click **New project**.
2. Pick your organization, give the project a name (e.g. `briefly`), and set a **database password**. Save the password somewhere safe; you need it in step 1.4.
3. Choose a **region**. Pick the one closest to where your Render service will run (step 2); Oregon (US West) and Frankfurt are good choices.
4. Click **Create new project** and wait for it to finish (a minute or two).

### 1.2 Turn on pgvector
The API turns it on by itself at first start, but doing it here first rules out a permissions problem.
1. Left sidebar: **Database** → **Extensions**.
2. Search for `vector`, then switch it **on** (keep the default schema, `extensions`).

### 1.3 Create the private bucket for PDFs
1. Left sidebar: **Storage** → **New bucket**.
2. Name: `documents`.
3. Leave **Public bucket** switched **off**. The bucket must be private: the API reads files with a server-side key, and browsers never get direct links.
4. Optional, under **Additional configuration**: set **Allowed MIME types** to `application/pdf` and a file size limit such as `50 MB`.
5. Click **Create bucket**.

(If you skip this step, the API creates a private `documents` bucket at startup.)

### 1.4 Copy the database connection string
1. Click **Connect** at the top of the project page.
2. Under **Connection String**, select the **Session pooler** tab. (It works over IPv4. The "Direct connection" is IPv6-only and Render can't reach it.)
3. Copy the URI. It looks like
   `postgresql://postgres.<project-ref>:[YOUR-PASSWORD]@aws-0-<region>.pooler.supabase.com:5432/postgres`
4. Replace `[YOUR-PASSWORD]` with the database password from step 1.1. If the password contains `@`, `:`, `/` or `#`, URL-encode it (for example `@` becomes `%40`).

You can paste the URI as it is. The API converts `postgresql://` for its driver and requires SSL. The **Transaction pooler** (port 6543) also works; the API notices the port and turns off prepared-statement caching, which that pooler needs. Use the session pooler unless you have a reason not to.

### 1.5 Copy the project URL and the server key
1. Left sidebar: **Project Settings** → **Data API**. Copy the **Project URL** (`https://<project-ref>.supabase.co`).
2. **Project Settings** → **API Keys**. Copy a **secret key** (`sb_secret_…`). On older projects, use the **service_role** key from the *Legacy API keys* tab instead. Either works.

This key can read and delete every file and bypasses row-level security. Only ever put it in the Render settings (step 2). Never put it in Vercel, in a `NEXT_PUBLIC_` variable, or in git.

---

## 2. Render (the API)

### 2.1 Create the service from the blueprint
1. Go to https://dashboard.render.com and click **New** → **Blueprint**.
2. Connect GitHub if asked, then select this repository. Render finds `render.yaml` at the root and shows one service, **briefly-api** (Docker, free plan, health check path `/health`).
3. Optional: in `render.yaml`, change `region: oregon` to the region nearest your Supabase project (`frankfurt`, `singapore`, `ohio`, `virginia`) before this step.
4. Render asks for the environment variables. Fill in:

| Variable | Value |
|---|---|
| `DATABASE_URL` | The session pooler URI from step 1.4 |
| `GROQ_API_KEY` | Your Groq key |
| `SECRET_KEY` | A long random string. Generate one with `python -c "import secrets; print(secrets.token_urlsafe(48))"` |
| `ALLOWED_ORIGINS` | For now `http://localhost:3000`; you replace it in step 4 |
| `STORAGE_BACKEND` | `supabase` |
| `SUPABASE_URL` | The Project URL from step 1.5 |
| `SUPABASE_SERVICE_ROLE_KEY` | The secret (or service_role) key from step 1.5 |
| `GROQ_REASONING_EFFORT` | `low` (if left blank, the model's own default is used, which spends more tokens) |

Leave the other optional variables blank to use their defaults (see `backend/.env.example` for what each does).

5. Click **Apply**. The first build takes 5–10 minutes: it installs the dependencies and bakes the embedding model into the image.

### 2.2 Check it
1. When the deploy shows **Live**, copy the service URL from the top of the page (`https://briefly-api-xxxx.onrender.com`).
2. Open `<that URL>/health` in a browser. You should see:
   ```json
   {"status":"ok","database":"ok","storage":"supabase","models":{"embedding":"not loaded","reranker":"disabled"}}
   ```
   - `"database":"unreachable"` (HTTP 503): check `DATABASE_URL`, the password, and that you used the **session pooler**.
   - The deploy fails with "Could not enable the pgvector extension": do step 1.2, then **Manual Deploy** → **Deploy latest commit**.
   - `"embedding":"not loaded"` is normal: the model loads on the first upload or question, not at startup.

The database tables are created automatically at every start (the migration is safe to run repeatedly).

**Without the blueprint**: **New** → **Web Service** → this repo → Language **Docker**, Dockerfile path `backend/Dockerfile`, Docker build context `backend`, Instance type **Free**, then **Advanced** → Health Check Path `/health`, and add the same environment variables.

---

## 3. Vercel (the website)

1. Go to https://vercel.com/new and **Import** this repository.
2. **Root Directory**: click **Edit** and choose `frontend`. Vercel detects Next.js; leave the build settings as they are.
3. Open **Environment Variables** and add:

| Name | Value |
|---|---|
| `NEXT_PUBLIC_API_URL` | The Render URL from step 2.2, with no trailing slash |
| `NEXT_PUBLIC_SITE_URL` | Your Vercel address, e.g. `https://briefly-yourname.vercel.app`. If you don't know it yet, put a placeholder, deploy, then fix it and redeploy (step 3.5). |

4. Click **Deploy**.
5. If you used a placeholder: **Settings** → **Environment Variables** → edit `NEXT_PUBLIC_SITE_URL` to the real domain (**Settings** → **Domains** shows it), then **Deployments** → latest → **⋯** → **Redeploy**. These variables are read at build time, so changing them always needs a redeploy.

---

## 4. Allow the website to call the API (Render again)

1. Render → **briefly-api** → **Environment**.
2. Set `ALLOWED_ORIGINS` to your Vercel address, with no trailing slash, e.g. `https://briefly-yourname.vercel.app`. For several origins, separate them with commas: `https://briefly-yourname.vercel.app,http://localhost:3000`.
3. Click **Save, rebuild, and deploy** (or **Save and deploy**).

Then open the website, create an account, upload a PDF and ask a question. The first request after the service has slept shows "Waking up the server — this can take up to a minute on the free plan." That is expected.

---

## 5. Keep-alive (GitHub Actions)

A free Supabase project is paused after about a week without activity. `.github/workflows/keepalive.yml` calls `/health` every third day, which runs one small database query. It never runs more often than every three days, so it doesn't keep the Render service awake.

1. GitHub → the repository → **Settings** → **Secrets and variables** → **Actions** → **Variables** tab → **New repository variable**.
2. Name `BRIEFLY_API_URL`, value your Render URL (no trailing slash) → **Add variable**.
3. **Actions** tab → **Keep-alive** → **Run workflow** to test it once. A green run means the API answered and the database is reachable.

GitHub stops scheduled workflows in a repository with no activity (commits, issues) for 60 days and emails you first. Click **Enable workflow** on the Actions tab if that happens.

---

## 6. Removing test accounts

`backend/scripts/cleanup_test_accounts.py` deletes accounts whose email matches a pattern (default `*@example.com`), together with their notebooks, documents, chunks, conversations and stored PDFs. **It only lists what it would delete unless you add `--yes`.** It refuses patterns that don't end in a fixed domain, so `*` or `*@*` can't wipe real accounts.

It uses the same settings as the API, so point it at the environment you mean to clean. To clean production from your machine, in PowerShell from the repository root:

```powershell
cd backend
$env:DATABASE_URL = "<the session pooler URI from step 1.4>"
$env:STORAGE_BACKEND = "supabase"
$env:SUPABASE_URL = "<Project URL>"
$env:SUPABASE_SERVICE_ROLE_KEY = "<secret key>"

python -m pip install -r requirements.txt   # once, in your virtualenv
python scripts/cleanup_test_accounts.py                       # dry run: lists accounts and counts
python scripts/cleanup_test_accounts.py --yes                 # deletes them
python scripts/cleanup_test_accounts.py --pattern "*@test.local" --yes
```

Close the PowerShell window afterwards so the production key doesn't linger in that session. (A "Missing environment variables: GROQ_API_KEY" line is harmless here; the script doesn't call the LLM.)

---

## What the free tiers mean in practice

Figures below were measured locally with the production Docker image limited to Render's free size (`--memory=512m --cpus=0.1`).

- **The first visit after a quiet spell is slow.** Render stops the service after 15 minutes without requests. The next request starts it again: Render's own start, plus about a minute for the API to boot on a tenth of a CPU. The website says so instead of looking broken.
- **Uploads index slowly.** A text-heavy 13-page PDF took about 2¼ minutes to index. Any upload that takes longer than 25 seconds finishes in the background: the PDF shows "Indexing…" and opens by itself when it's ready. Questions themselves are quick (about a second plus the Groq call), because the embedding model is already loaded by then.
- **Answers don't use the cross-encoder reranker in production.** With it, the server peaked at about 506 MB of its 512 MB during a question and took about 30 seconds to rerank. Without it, the peak was about 350 MB and a question took about a second. Answers still use hybrid (keyword and meaning) search. With more memory, set `RERANKER=local` on Render.
- **An upload interrupted by a restart is dropped.** If the service restarts or redeploys while a PDF is indexing, that upload is treated as failed once it has been "Indexing…" for 10 minutes: its partial data and stored file are removed, and it disappears from the notebook. Upload it again.
- **The server's disk is temporary**, which is why PDFs live in Supabase Storage (`STORAGE_BACKEND=supabase`). Nothing important is kept on Render.
- **Space.** In testing the database used roughly 20 KB per indexed page (text-heavy pages, indexes included), so the 500 MB database holds on the order of 20,000 pages. The 1 GB of file storage holds the PDFs themselves, so it fills by their file size. Deleting a notebook frees both.
- **Supabase pauses idle projects.** The keep-alive in step 5 prevents it. If a project does pause, restore it from the Supabase dashboard; nothing is lost.
- **Groq's free limits still apply.** When Groq is busy, Briefly says "Briefly is busy right now. Try again in N seconds." and nothing is lost.
- **Render free gives 750 instance hours a month.** One service that sleeps when idle stays well inside that.
