"""03_figures.py - redraws every results figure of Chapter 5 into figures/*.png

Needs: run 02_logs_allocation.py first (it writes output/runs_long.csv and output/task_level.csv).
File names match the \\includegraphics names in the thesis, so they can be dropped into graphics/.
"""
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from scipy import stats
from common import load, ci95, SC, OUT, FIG

plt.rcParams.update({"font.size": 10, "axes.spines.top": False, "axes.spines.right": False,
                     "axes.grid": True, "grid.color": "#e6e6e6", "grid.linewidth": .6,
                     "axes.axisbelow": True, "savefig.dpi": 200, "savefig.bbox": "tight"})
COL = dict(A="#257de0", B="#f47230", C="#00b894", D="#f2a600")   # validated, colour-blind safe
GREY = "#bdbdbd"
d = load()
R = pd.read_csv(OUT / "runs_long.csv")
T = pd.read_csv(OUT / "task_level.csv")


def spaghetti(ax, stem, ylabel, title):
    x = np.arange(4)
    for _, r in d.iterrows():
        ax.plot(x, [r[f"{stem}_{s}"] for s in SC], color=GREY, lw=.7, alpha=.7, zorder=1)
    for i, s in enumerate(SC):
        v = d[f"{stem}_{s}"]
        lo, hi = ci95(v) if v.std() > 0 else (v.mean(), v.mean())
        ax.errorbar(i, v.mean(), yerr=[[v.mean() - lo], [hi - v.mean()]], fmt="o", ms=8,
                    color=COL[s], ecolor="#333", capsize=4, lw=1.5, zorder=3,
                    markeredgecolor="white", markeredgewidth=1.5)
        ax.annotate(f"{v.mean():.1f}", (i, v.mean()), xytext=(10, 0), textcoords="offset points",
                    va="center", fontsize=9, color="#191919")
    ax.set_xticks(x, [f"Scenario {s}" for s in SC])
    ax.set_ylabel(ylabel)
    ax.set_title(title, loc="left", fontsize=11)


# 1  fig_pss_pv - PSS and PV per scenario
fig, axes = plt.subplots(1, 2, figsize=(10, 4))
spaghetti(axes[0], "PSS", "PSS (%)", "(a) Preference satisfaction score")
spaghetti(axes[1], "PV", "PV (%)", "(b) Preference violation")
fig.savefig(FIG / "fig_pss_pv.png"); plt.close(fig)

# 2  fig_time - completion time per scenario
fig, ax = plt.subplots(figsize=(6.5, 4.2))
spaghetti(ax, "Time", "Completion time (s)", "Completion time per scenario (mean, 95% CI)")
fig.savefig(FIG / "fig_time.png"); plt.close(fig)

# 3  fig_correlations_all - dPSS vs dTime, 84 points
fig, ax = plt.subplots(figsize=(6, 4.5))
allx, ally = [], []
for s in "BCD":
    x, y = d[f"PSS_{s}"] - d["PSS_A"], d[f"Time_{s}"] - d["Time_A"]
    ax.scatter(x, y, s=36, color=COL[s], edgecolor="white", linewidth=1, label=f"{s} vs A", zorder=3)
    allx += list(x); ally += list(y)
r, p = stats.pearsonr(allx, ally)
b, a = np.polyfit(allx, ally, 1)
xx = np.linspace(min(allx), max(allx), 50)
ax.plot(xx, a + b * xx, "--", color="#333", lw=1.2)
ax.axhline(0, color="#999", lw=.8)
ax.set_xlabel("ΔPSS vs Scenario A (percentage points)")
ax.set_ylabel("ΔTime vs Scenario A (s)")
ax.set_title(f"Pearson r = {r:.2f}, p = {p:.3f}, n = {len(allx)}", loc="left", fontsize=10)
ax.legend(frameon=False)
fig.savefig(FIG / "fig_correlations_all.png"); plt.close(fig)

# 4  fig_learning2 - (a) time by run position, (b) per scenario and position
fig, axes = plt.subplots(1, 2, figsize=(11, 4.2))
ax = axes[0]
for i in range(1, 5):
    v = d[f"Time_Run{i}"]
    lo, hi = ci95(v)
    ax.errorbar(i, v.mean(), yerr=[[v.mean() - lo], [hi - v.mean()]], fmt="o", ms=8, color="#257de0",
                ecolor="#333", capsize=4, markeredgecolor="white", markeredgewidth=1.5)
    ax.annotate(f"{v.mean():.0f} s", (i, v.mean()), xytext=(10, 0), textcoords="offset points",
                va="center", fontsize=9)
ax.set_xticks(range(1, 5), ["1st run", "2nd run", "3rd run", "4th run"])
ax.set_ylabel("Completion time (s)")
ax.set_title("(a) All 112 runs by position (mean, 95% CI)", loc="left", fontsize=11)
ax = axes[1]
g = R.groupby(["Scenario", "Position"]).Time.mean().unstack(0)
for s in SC:
    ax.plot(g.index, g[s], "-o", color=COL[s], lw=2, ms=7, markeredgecolor="white", label=s)
    ax.annotate(s, (4, g.loc[4, s]), xytext=(8, 0), textcoords="offset points", va="center",
                fontsize=9)
ax.set_xticks(range(1, 5), ["1st", "2nd", "3rd", "4th"])
ax.set_xlabel("Run position")
ax.set_title("(b) Mean per scenario and position (7 runs each)", loc="left", fontsize=11)
ax.legend(title="Scenario", frameon=False, ncol=4, loc="upper right")
fig.savefig(FIG / "fig_learning2.png"); plt.close(fig)

# 5  fig_ratings - mean ratings, positive items and burden items
pos = [("Satisf", "Performance\nsatisfaction"), ("Smooth", "Smoothness"), ("Fair", "Fairness"),
       ("Respected", "Preferences\nrespected"), ("Trust", "Trust")]
neg = [("Rushed", "Rushed"), ("Effort", "Effort"), ("Stress", "Stress"), ("RawTLX", "Workload\n(Raw TLX)")]
fig, axes = plt.subplots(1, 2, figsize=(12, 4.2), gridspec_kw=dict(width_ratios=[5, 4]))
for ax, items, title, ylim in [(axes[0], pos, "Positive items (higher is better)", (0, 10)),
                               (axes[1], neg, "Burden items (lower is better)", (0, 10))]:
    w = .19
    for j, s in enumerate(SC):
        vals = [d[f"{c}_{s}"].mean() for c, _ in items]
        ax.bar(np.arange(len(items)) + (j - 1.5) * w, vals, w * .9, color=COL[s], label=s)
    ax.set_xticks(range(len(items)), [l for _, l in items])
    ax.set_ylim(*ylim); ax.set_ylabel("Mean rating (1-10)")
    ax.set_title(title, loc="left", fontsize=11)
axes[0].legend(title="Scenario", frameon=False, ncol=4, loc="upper left", bbox_to_anchor=(0, -.18))
fig.savefig(FIG / "fig_ratings.png"); plt.close(fig)

# 6  fig_ranking - how often each scenario got rank 1..4
fig, ax = plt.subplots(figsize=(7, 4))
counts = pd.DataFrame({s: d[f"Rank_{s}"].value_counts().reindex([1, 2, 3, 4], fill_value=0) for s in SC})
w = .19
for j, rank in enumerate([1, 2, 3, 4]):
    shade = ["#1a5aa6", "#4f97e6", "#9cc4f1", "#d6e6f9"][j]
    vals = counts.loc[rank]
    bars = ax.bar(np.arange(4) + (j - 1.5) * w, vals, w * .9, color=shade, label=f"Rank {rank}")
    for b_, v in zip(bars, vals):
        if rank in (1, 4):
            ax.annotate(str(v), (b_.get_x() + b_.get_width() / 2, v), xytext=(0, 2),
                        textcoords="offset points", ha="center", fontsize=8)
ax.set_xticks(range(4), [f"Scenario {s}" for s in SC])
ax.set_ylabel("Participants (of 28)")
ax.set_title("Ranking after the experiment (rank 1 = felt most right)", loc="left", fontsize=11)
ax.legend(frameon=False, ncol=4, loc="upper center", bbox_to_anchor=(.5, -.1))
fig.savefig(FIG / "fig_ranking.png"); plt.close(fig)

# 7  fig_pss_three - PSS vs respected / satisfaction / estimated share (112 runs)
pairs = [("Respected", "Preferences respected (1-10)", "spearman"),
         ("Satisf", "Performance satisfaction (1-10)", "spearman"),
         ("PercPref", "Estimated share of preferred tasks (%)", "pearson")]
fig, axes = plt.subplots(1, 3, figsize=(13, 4))
rng = np.random.default_rng(1)
for ax, (stem, lab, kind) in zip(axes, pairs):
    for s in SC:
        y = d[f"{stem}_{s}"].astype(float)
        jit = rng.uniform(-.15, .15, len(y)) if stem != "PercPref" else 0
        ax.scatter(d[f"PSS_{s}"], y + jit, s=28, color=COL[s], edgecolor="white", lw=.8, label=s)
    x = np.concatenate([d[f"PSS_{s}"] for s in SC]); y = np.concatenate([d[f"{stem}_{s}"] for s in SC])
    b, a = np.polyfit(x, y, 1)
    ax.plot([x.min(), x.max()], [a + b * x.min(), a + b * x.max()], "--", color="#333", lw=1.2)
    rr, pp = (stats.spearmanr if kind == "spearman" else stats.pearsonr)(x, y)
    sym = "r_s" if kind == "spearman" else "r"
    ax.set_title(f"${sym}$ = {rr:.2f}, p = {pp:.3f}", loc="left", fontsize=10)
    ax.set_xlabel("PSS (%)"); ax.set_ylabel(lab)
axes[1].legend(title="Scenario", frameon=False, ncol=4, loc="upper center", bbox_to_anchor=(.5, -.15))
fig.savefig(FIG / "fig_pss_three.png"); plt.close(fig)

# 8  fig_allocation_screwing - share of participants where the robot screwed
SCREWS = [("Hospital_green_screw", "Hospital green"), ("Hospital_orange_screw", "Hospital orange"),
          ("Wheel_holder_brown_screw", "Wheel holder brown"), ("Wheel_holder_blue_screw", "Wheel holder blue")]
share = R.groupby("Scenario")[[f"robot_{t}" for t, _ in SCREWS]].mean() * 100
fig, ax = plt.subplots(figsize=(7.5, 4))
w = .19
for j, s in enumerate(SC):
    bars = ax.bar(np.arange(4) + (j - 1.5) * w, share.loc[s], w * .9, color=COL[s], label=s)
ax.set_xticks(range(4), [l for _, l in SCREWS])
ax.set_ylim(0, 110); ax.set_ylabel("Robot performed the task (% of 28)")
ax.legend(title="Scenario", frameon=False, ncol=4, loc="upper center", bbox_to_anchor=(.5, -.1))
ax.set_title("Screwing tasks done by the robot, per scenario", loc="left", fontsize=11)
fig.savefig(FIG / "fig_allocation_screwing.png"); plt.close(fig)

# 9  fig_task_means_v4 - mean score per flexible task, coloured by category
CAT = {"Wheel": "Tight insertion", "Snap_middle": "Pressing", "Snap_top": "Pressing",
       "Dovetail_top": "Two-handed", "Hospital_green_screw": "Screwing",
       "Hospital_orange_screw": "Screwing", "Wheel_holder_brown_screw": "Screwing",
       "Wheel_holder_blue_screw": "Screwing"}
CCOL = {"Loose insertion": "#257de0", "Tight insertion": "#f47230", "Screwing": "#00b894",
        "Pressing": "#f2a600", "Two-handed": "#ee7fac"}
tm = T.groupby("Task").Score.mean().sort_values()
fig, ax = plt.subplots(figsize=(8, 6.5))
cats = [CAT.get(t, "Loose insertion") for t in tm.index]
ax.barh(range(len(tm)), tm.values, .7, color=[CCOL[c] for c in cats])
for i, v in enumerate(tm.values):
    ax.annotate(f"{v:.2f}", (v, i), xytext=(4, 0), textcoords="offset points", va="center", fontsize=8)
ax.set_yticks(range(len(tm)), [t.replace("_", " ") for t in tm.index])
ax.axvline(4, ls="--", color="#666", lw=1)
ax.set_xlim(0, 8); ax.set_xlabel("Mean preference score (0-8), N = 28")
ax.grid(axis="y", visible=False)
from matplotlib.patches import Patch
ax.legend(handles=[Patch(color=c, label=k) for k, c in CCOL.items()], frameon=False,
          loc="lower right", title="Category")
fig.savefig(FIG / "fig_task_means_v4.png"); plt.close(fig)

# 10 Preference_category - single-choice question before scoring (counts typed in from the
#    questionnaire export; the 4th option is 28 - 21 = 7 -> CONFIRM label and count in the export)
cat = pd.Series({"Mix of liking the task\nand other factors": 10,
                 "How easy, safe or comfortable\nthe task felt": 10,
                 "How much I like the task\n(confirm label and count)": 7,
                 "Something else": 1}).sort_values()
fig, ax = plt.subplots(figsize=(7, 3.2))
ax.barh(range(len(cat)), cat.values, .6, color="#257de0")
for i, v in enumerate(cat.values):
    ax.annotate(str(v), (v, i), xytext=(4, 0), textcoords="offset points", va="center")
ax.set_yticks(range(len(cat)), cat.index); ax.set_xlabel("Participants (of 28)")
ax.grid(axis="y", visible=False)
fig.savefig(FIG / "Preference_category.png"); plt.close(fig)
print("figures written to", FIG)
