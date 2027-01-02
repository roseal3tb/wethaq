# Dataset sources and licenses

Checked on 29 December 2026; source and current export rechecked on 1 January 2027. A license is named here only where the publisher states it. "Public" does not mean "free to redistribute".

| Dataset | Used for | License found | State |
|---|---|---|---|
| RAF spare-parts demand | Forecasting comparison | **None found** | Open: ask for the terms |
| Synthetic aviation panel | Inventory simulation | CC BY 4.0 on the dataset it very likely comes from | Open: compare the file with the published one |
| Wethaq demonstration data | Running and testing the system | Not needed for the project's own data | Clear |

This repository has no license file of its own, so nothing here grants rights over any of these datasets.

## 1. RAF spare-parts demand

| Field | Entry |
|---|---|
| Content | 5,000 parts, 84 monthly quantities each, January 1996 to December 2002. No personal data |
| Nature | Real historical demand of the UK Royal Air Force, published for research. Not classified or current operational data |
| Associated study | R. H. Teunter and L. Duncan, "Forecasting intermittent demand: a comparative study", *J. Oper. Res. Soc.* 60(3), 321–329, 2009, doi:10.1057/palgrave.jors.2602569. Other papers cite Eaves and Kingsman (2004) or Syntetos and Boylan (2005) as the origin. The 2005 study used 3,000 automotive parts, so it is not the origin of the RAF data |
| Copy used | Supplied to the team by the supervisor. Where that copy was obtained is not recorded |
| Public copy | <https://github.com/canerturkmen/gluon-ts/tree/intermittent-datasets/datasets/>, named as the public location by Türkmen et al., *PLOS ONE*, 2021, doi:10.1371/journal.pone.0259764. The baseline rows computed on it equal the project's earlier rows (`analysis/README.md`) |
| License | No explicit RAF-specific redistribution terms found. The PLOS ONE article links to the public copy and is CC BY; the GluonTS fork's `intermittent-datasets` branch has a root Apache-2.0 LICENSE and Amazon NOTICE; the CRAN package `fable.intermittent` declares LGPL ≥3. None of these checks establishes that those publishers have permission to license the original RAF data for redistribution. See §1.1; do not infer dataset rights from software/article licenses. |
| In this repository | Aggregate results and checksums only. From `4a04e4a` (21 November 2026) until 29 December 2026 the repository also held the full monthly history of 40 parts (3,360 values, 0.8% of the set) in `raf-forecasts.json`; older commits still contain it. The dashboard now draws 40 synthetic series made by `analysis/scripts/raf_export.py` |
| Decision | 29 December 2026, by rose: the raw series are removed from the current version until the terms are known; the data stays on the team computer; aggregate results, the source and the scripts stay published. Git history is not rewritten, because that is a separate step that affects the project record |

Wording that this evidence supports:

> The RAF dataset is publicly available and widely used in intermittent-demand research. No explicit license or redistribution terms were found at the sources checked, so none is claimed here.

### 1.1 KB-8 follow-up — 1 January 2027

| Source checked | Finding |
|---|---|
| [Türkmen et al. (2021), data availability](https://doi.org/10.1371/journal.pone.0259764) | Identifies the public GitHub location; no separate RAF redistribution terms found. |
| [GluonTS fork, branch LICENSE](https://github.com/canerturkmen/gluon-ts/blob/intermittent-datasets/LICENSE) and [NOTICE](https://github.com/canerturkmen/gluon-ts/blob/intermittent-datasets/NOTICE) | GitHub contents API returned Apache-2.0 and the Amazon copyright notice. `datasets/LICENSE`, `datasets/LICENSE.txt` and `datasets/README.md` returned 404; the entire directory tree was not independently enumerated. A software license is not evidence of the upstream data owner's authorization. |
| [CRAN package documentation](https://cran.r-project.org/web/packages/fable.intermittent/refman/fable.intermittent.html) and [RAF entry](https://rdrr.io/cran/fable.intermittent/man/raf.html) | Package license LGPL ≥3; RAF entry attributes Syntetos & Boylan (2005) and links to the same public copy without separate RAF terms. |
| [Mendeley Data v1](https://doi.org/10.17632/htn863826t.1) | Confirms CC BY 4.0 for the deposited **synthetic** aviation dataset, 12,960 observations, 60 parts, 3 locations, 72 months, seed 42. File identity for our local copy remains to be confirmed against the publisher's bytes. |

**Current version verification:** at main `13a2109`, both `src/data/raf-forecasts.json` and `analysis/results/raf-forecasts.json` have identical Git blob SHA `782ddbaed662bc4ff9d90990e6d058f7ca456e09`, 40 `DEMO-xx` series and explicit synthetic metadata. The generator produces seeded synthetic series independently of RAF histories. The existing unit test checks the labels and identical exports. The additional ignore rules and CI tracked-path check reduce the risk of accidentally recommitting the known raw RAF input; they cannot detect renamed data or archives and are not a full privacy scan.

**Open actions:** ask the supervisor/source provider to identify the original supplier of the team's copy and obtain written redistribution terms from the appropriate rights holder. Record the response and exact dataset version or checksum. Do not republish raw RAF data based solely on public availability. Earlier Git commits still retain the 40 prior series; no history rewriting or deletion of tags/commits is authorized. If removal from history is required by the rights holder or university, agree a recovery/migration plan with the team and Lovable first. No legal conclusion is claimed.

## 2. Synthetic aviation panel

| Field | Entry |
|---|---|
| Content | 60 parts, 3 locations, 72 months (2018 to 2023), 12,960 rows, 13 columns |
| Copy used | Supplied to the team by the supervisor, with its generator script |
| Very likely source | G. Ghatole, "Synthetic Aviation Spare Parts Demand Inventory and Stockout Dataset for Supply Chain Analytics and Digital Twin Research", Mendeley Data, version 1, 2026, doi:10.17632/htn863826t.1, <https://data.mendeley.com/datasets/htn863826t> |
| Evidence | Same file name, generator name, parts, locations, period and row count. **Not proven yet:** the project's file has not been compared with the published one. Its SHA-256 is in `analysis/results/MANIFEST.json` |
| License | CC BY 4.0 as stated on that page: use and adaptation are allowed with credit to the author, a link to the license and a note of changes |
| In this repository | Derived results only |

## 3. Wethaq demonstration data

Generated by the application and its scripts (for example `src/data/mock.ts`, and the 40 `DEMO-` series of the forecasting page from `analysis/scripts/raf_export.py`, seed 2026). The people, organisations and accounts are fictional.

## 4. Candidate for a new forecast evaluation: was it used before?

Checked on 2 January 2027, before any decision. **The data was not downloaded or opened, and nothing was run.**

Candidate: Monash Car Parts (`carparts` in the R package `expsmooth`; Zenodo 4656022, and 4656021 with missing values filled by zero): 2,674 monthly series, January 1998 to March 2002, published as CC BY 4.0. It records sales of car parts, not aviation demand.

| Where | What was searched | Result |
|---|---|---|
| This repository: every branch and pull request, 577 commits | Added and removed lines, file names and commit messages, for the names of the set, its archive and its R packages | No trace |
| Inputs of the analysis scripts and the forecast service, `analysis/results/MANIFEST.json` | Every data file that is read | Only the RAF file, the synthetic aviation panel and its generator |
| The project's shared files: reports, uploads, older packages, also inside archives | Names and text | One chapter cites another study with 1,709 car parts (Nathan et al., 2025). No data |

What this does not show:

- The folder `Wethaq_Datasets` on the team's computer was not part of this search.
- On 27 December 2026 the RAF copy was taken from a public folder that belongs to a study which also uses Car Parts (Türkmen et al., 2021). Only the RAF file is recorded as read. Whether another file was fetched with it is not recorded.
- Nobody can learn from files whether a person has seen the data or its published results. Each team member states that. The AI assistants may know published results on this set from their training, so "no one has seen it" can be said of the project's work only.

Until the team members state it and the protocol is approved, call the set "no recorded use in the project", not "unseen".
