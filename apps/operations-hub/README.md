# Operations Hub (Fabric app)

A sample web app built with Fabric Apps (preview) and the Rayfin SDK and CLI (2.0.1), on
top of the semantic models, data agents and streaming telemetry in this repository. It
shows dashboards, a map and live equipment readings, lets people record equipment
condition on simple 3D models, sends changes to a named approver (four-eyes), and
answers questions through the data agents and Fabric IQ. All data is synthetic.

Sample code, not a supported product.

## Pages

| Page | What it does |
| --- | --- |
| Overview, Planning, Maintenance, Procurement | Figures and trends from the three semantic models; the overview also has a one-line live equipment status |
| Live | Equipment telemetry from the Eventhouse, refreshed every 5 seconds: tiles with alarm state, alarm episodes and a chart per tag. One click hands a tag to the maintenance data agent, the optional Foundry agent, or the 3D view as a prefilled finding |
| Map | Installations and yards; a marker opens the site in 3D |
| 3D assets | A 3D model per site drawn in code, the equipment register, condition, findings and a 4D plan |
| Approvals | Which projects are pushed and when; changes become requests that a named approver decides |
| Ask the data | One data agent directly, an optional Foundry agent that picks one, or Fabric IQ on one semantic model with your own access (preview). An answer that arrives after you leave the page stays in the conversation |
| Ideas | Ideas and votes |
| Access | Who can do what |

## How the app reaches the data

| # | Path | Pages | Runs as |
| --- | --- | --- | --- |
| 1 | Semantic-model connector (DAX) | Overview, Planning, Maintenance, Procurement, Map | The signed-in user, with their own model permissions and row-level security |
| 2 | The app's own SQL database, through its data API | 3D assets, Approvals, Ideas | The app, after checking the rules in `rayfin/data/` for the signed-in user |
| 3 | Functions that call a data agent, a Foundry agent or the Eventhouse | Ask the data (agent cards), Live, the overview's live status | The owner of the app item, for every user |
| 4 | Fabric IQ connector (`fabriciq`, preview) | Ask the data (Fabric IQ card) | The signed-in user, with their own access to the semantic model |

Path 3 gives every user the owner's access to the agents' data and the telemetry, so
deploy as an owner who may see only what all users may see. The agent functions return
the caller's Rayfin user id (`ctx.user.id`, pseudonymous, not an e-mail address) and log
it with the outcome, never the question or the answer. Workspace roles bypass path 2:
anyone with a role in the workspace, Viewer included, can read the app's database
directly. Give users the app, not the workspace.

## Files

| Path | What it holds |
| --- | --- |
| `rayfin/rayfin.yml` | Sign-in, database, hosting, functions, the three semantic-model connectors and the Fabric IQ connector (`fabriciq`) |
| `rayfin/data/` | The app's tables and their access rules, one file per table |
| `rayfin/functions/src/function_app.ts` | `askDataAgent`, `askFoundryAgent`, `liveTelemetryKusto` and `liveTelemetry`, with their settings at the top |
| `src/pages/` | The pages (React) |
| `src/live/` | Live telemetry: parsing the KQL results, alarm limits, the polling hook and the simulator for the local preview |
| `src/ask/` | Ask the data: the conversation (kept outside the page), who answers, and recorded answers for the local preview |
| `src/lib/fabricIq.ts` | Fabric IQ for Ask the data, with the semantic model IDs it may ask |
| `src/lib/telemetry.ts` | Optional browser telemetry (see below) |
| `src/ops/` | Data and rules for 3D assets and Approvals; `seed.json` is the sample data |
| `src/three/` | The 3D models and viewer (three.js) |

## Set up

You need:

- The samples deployed to a workspace: the foundation, streaming and agents phases of
  [the setup guide](../../docs/setup.md), with the three data agents published.
- Fabric Apps enabled in the tenant (preview), and the workspace on a capacity in a
  supported region.
- Node.js 22.12+ or 24, and Contributor or higher in the workspace. Node.js 20 has reached
  end of life, and the `tar` and `tedious` versions the Rayfin CLI uses here need Node.js 22.

Then:

1. **Connect the semantic models.** In `rayfin/rayfin.yml`, replace `YOUR-WORKSPACE-GUID`
   and the three `YOUR-…-MODEL-GUID` values with the IDs of
   `sm_contoso_dev_swc_planning_01`, `sm_contoso_dev_swc_maintenance_01` and
   `sm_contoso_dev_swc_procurement_01`. Each ID is in the item's Fabric URL. Set the same
   three model IDs in `IQ_MODELS` in `src/lib/fabricIq.ts` for Fabric IQ.
2. **Point Ask the data at the agents.** At the top of
   `rayfin/functions/src/function_app.ts`, set `WORKSPACE_ID` and the three data agent
   IDs. For the optional Foundry agent, also set `FOUNDRY_PROJECT` and `FOUNDRY_AGENT`.
   Give that agent the data agents as tools through the
   [Fabric IQ tool](https://learn.microsoft.com/azure/foundry/agents/how-to/tools/fabric-iq).
   With connections that pass on the caller's token, the agents answer as the app owner.
3. **Point Live at the Eventhouse.** In the same file, set `TELEMETRY_QUERY_URI` to the
   Query URI on the **Database details** card of `kdb_contoso_dev_swc_telemetry_01`. The
   owner of the app item runs the query, so they need read access to that database, for
   example through their workspace role.
4. **Name the approvers.** Create `rayfin/.env` with
   `RAYFIN_PUBLIC_APPROVERS=you@contoso.com` (comma-separated e-mail addresses). Without
   it nobody can approve. In our tests, Entra groups did not reach the app's rules.
5. **Build and deploy** from this folder:

   ```bash
   npm ci
   npm run check
   npx rayfin login
   npx rayfin up --workspace-id "$WORKSPACE_ID"
   ```

   Without `--workspace-id`, Rayfin deploys to My Workspace. The deploy prints the app
   URL and writes `rayfin/.env` and `rayfin/.deployments.json`, both git-ignored. If
   sign-in fails on a machine without a credential store, see
   [Troubleshoot Fabric Apps](https://learn.microsoft.com/fabric/apps/troubleshooting).
6. **Load the sample data.** Open the app as an approver, go to Approvals and select
   **Load sample data**. It only adds missing rows. To regenerate `src/ops/seed.json`,
   run `python tools/build_app_ops_data.py` from the repository root.
7. **Share the app.** Give users **Run and interact** on the app item, plus Read and
   Build on the three semantic models, which the dashboards and Fabric IQ use as them.
   Do not give them a workspace role.

## Live page

The page runs one fixed KQL query on `kdb_contoso_dev_swc_telemetry_01` through the app's
functions; callers choose only the window (5, 10, 15 or 30 minutes). `liveTelemetryKusto`
sends it with a Kusto token, the Eventhouse's own audience (a Rayfin 2.0 custom audience).
If that call fails once, the page switches to `liveTelemetry`, which sends the same query
with the SQL-audience token; the Eventhouse accepts both. The **Latest reading** card
shows which token answered.

To see live readings, run the telemetry notebook `nb_contoso_dev_swc_telemetry_01` or,
from the repository root,
`python tools/verify_streaming.py --workspace-id "$WORKSPACE_ID" --seconds 1800`.
In the default mode the first pump goes into bearing wear for part of every three-minute
cycle, so its tile moves between alarm, watch and OK. When no reading arrived in the last
two minutes, the page replays the last run and says so: the charts show the run's final
minutes, and every tile is stale (grey) rather than in the state the run ended in. The
alarm limit, 5 mm/s, is illustrative and not an engineering limit.

## Browser telemetry

The app can send page views and three events (`ask.answered`, `ask.failed`,
`live.handoff`) to its own Application Insights resource through
`@microsoft/rayfin-telemetry`. Event attributes are fixed values (agent, model, tag
number, duration), never question text, answers or names. Telemetry starts only when
the deployed runtime config contains a connection string, which needs
`services.telemetry` in `rayfin/rayfin.yml`. It is off in this sample.

To turn it on, run `npx rayfin telemetry enable`, then deploy again. After
`npx rayfin telemetry disable`, the next deploy deletes the telemetry resource and the
data collected so far. When we tested on 22 November 2026, the telemetry endpoint was
not yet available for our workspace (HTTP 404).

## Work locally

| Command | What it does |
| --- | --- |
| `npm run check` | Tests, type-check and build |
| `npm run dev` | The front end on your machine against the deployed backend (after the first deploy) |
| `npx vite`, then open `/preview.html` | Live (simulated readings), Ask the data (recorded agent answers), 3D assets, Approvals and Access with in-memory sample data; no Fabric or sign-in |

## Remove

Delete the workspace you created for the samples; the app goes with it. To keep the
workspace, delete the app item and its child items (SQL database, user data functions).

## Limits

- Fabric Apps is in preview. Functions run as the app owner and stop after 240 seconds.
- The Fabric IQ connector is a preview connector. The Fabric backend for the workspace
  must support it; otherwise the Fabric IQ card reports that the connector is not available.
- Deployment pipelines and Git integration don't support Fabric apps yet. Deploy each
  workspace with `rayfin up`, for example from CI.

## Licence

The app was scaffolded from a Fabric Apps template that carries the MIT licence in
[LICENSE](LICENSE). The repository [licence](../../LICENSE) applies to the rest.
