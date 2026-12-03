"""02_logs_allocation.py - numbers that come from the TaskMind run logs, not the JASP file.

Reads participant_logs/P0XX/P0XX_{A,B,C,D}.xlsx (sheets Summary, Task_Preferences, Inspections)
and recomputes:
  * Table 'Task allocation per scenario' (robot flexible tasks, mean score robot/human tasks)
  * Share of participants for whom the robot did each screwing task (figure fig_allocation_screwing)
  * Corrections per scenario and per run position (from the logs)
  * Hospital screw failure: human placed the hospital top, robot screwed
  * Mean preference score per flexible task (figure fig_task_means)
Writes output/runs_long.csv, output/task_level.csv and appends to output/check_vs_thesis.csv
"""
import numpy as np
import pandas as pd
from scipy import stats
from common import load, SC, LOGS, OUT

d = load()
order = {r.PID: [r.Run1, r.Run2, r.Run3, r.Run4] for r in d.itertuples()}

FIXED = {"Bridge_rod_placement", "Wheel_screw", "Inspection"}
SCREWS = ["Hospital_green_screw", "Hospital_orange_screw",
          "Wheel_holder_brown_screw", "Wheel_holder_blue_screw"]
HOSP_TOP = ["Hospital_big_top", "Hospital_small_top"]
HOSP_SCREWS = ["Hospital_green_screw", "Hospital_orange_screw"]

runs, tasks = [], []
for pid in d.PID:
    for s in SC:
        x = pd.read_excel(LOGS / pid / f"{pid}_{s}.xlsx", sheet_name=None)
        summ = x["Summary"].iloc[0]
        tp = x["Task_Preferences"]
        flex = tp[~tp.Task_Name.isin(FIXED)]
        ins = x.get("Inspections", pd.DataFrame(columns=["Task_Name", "Fixed_Count"]))
        hosp_fix = ins.loc[ins.Task_Name == "Hospital_screws", "Fixed_Count"].sum()
        who = dict(zip(tp.Task_Name, tp.Assigned_To))
        robot = flex[flex.Assigned_To == "Robot"]
        human = flex[flex.Assigned_To == "Human"]
        runs.append(dict(
            PID=pid, Scenario=s, Position=order[pid].index(s) + 1,
            Time=summ.Total_Time_s, PSS=summ.PSS_pct, Fix=summ.Inspection_Fixed,
            robot_flex=len(robot), robot_mean_score=robot.Preference_Score.mean(),
            human_mean_score=human.Preference_Score.mean(),
            human_top_robot_screw=all(who[t] == "Human" for t in HOSP_TOP) and
            all(who[t] == "Robot" for t in HOSP_SCREWS),
            any_human_top_robot_screw=any(who[t] == "Human" for t in HOSP_TOP) and
            all(who[t] == "Robot" for t in HOSP_SCREWS),
            robot_all_hospital=all(who[t] == "Robot" for t in HOSP_TOP + HOSP_SCREWS),
            hosp_fix=hosp_fix,
            **{f"robot_{t}": who[t] == "Robot" for t in SCREWS}))
        if s == "A":   # scores are the same in every run file; take them once
            for t, sc in zip(flex.Task_Name, flex.Preference_Score):
                tasks.append(dict(PID=pid, Task=t, Score=sc))

R = pd.DataFrame(runs)
T = pd.DataFrame(tasks)
R.to_csv(OUT / "runs_long.csv", index=False)
T.to_csv(OUT / "task_level.csv", index=False)

checks = []


def check(section, measure, thesis, python, tol=None):
    if tol is None:
        s = str(thesis)
        tol = 0.5 * 10 ** (-(len(s.split(".")[1]) if "." in s else 0)) + 1e-9
    try:
        ok = abs(float(python) - float(thesis)) <= tol
    except (TypeError, ValueError):
        ok = str(python) == str(thesis)
    checks.append(dict(section=section, measure=measure, thesis=thesis,
                       python=python if isinstance(python, str) else round(float(python), 4),
                       match="yes" if ok else "CHECK"))


print("Task allocation per scenario (Table tab:res_alloc)")
alloc = R.groupby("Scenario")[["robot_flex", "robot_mean_score", "human_mean_score"]].mean()
print(alloc.round(2))
for s, a, b, c in zip(SC, [9.0, 9.0, 8.5, 8.0], [3.79, 2.81, 1.94, 1.50], [4.21, 5.20, 5.84, 6.00]):
    check("Ch5 manipulation (logs)", f"robot flexible tasks {s}", a, alloc.loc[s, "robot_flex"], tol=.05)
    check("Ch5 manipulation (logs)", f"mean score robot tasks {s}", b, alloc.loc[s, "robot_mean_score"])
    check("Ch5 manipulation (logs)", f"mean score human tasks {s}", c, alloc.loc[s, "human_mean_score"])

print("\nShare of participants for whom the robot did each screwing task")
scr = R.groupby("Scenario")[[f"robot_{t}" for t in SCREWS]].mean() * 100
print(scr.round(1))
check("Ch5 manipulation (logs)", "Scenario A: robot did all 4 screwing tasks for everyone", "yes",
      "yes" if (scr.loc["A"] == 100).all() else str(scr.loc["A"].round(1).tolist()))

print("\nCorrections (Inspection_Fixed in the logs)")
fx = R.groupby("Scenario").Fix.mean()
fp = R.groupby("Position").Fix.sum()
print(fx.round(2).to_dict(), "per position:", fp.to_dict())
for s, v in zip(SC, [1.8, 0.8, 0.8, 0.9]):
    check("Ch5 descriptives (logs)", f"Corrections mean {s}", v, fx[s])
for i, v in zip(range(1, 5), [25, 25, 28, 25]):
    check("Ch5 RQ1 learning (logs)", f"corrections in position {i}", v, fp[i], tol=0)
for k, vals in dict(median=[2, 1, 1, 1], sd=[1.6, 1.0, 0.9, 1.0], min=[0] * 4, max=[6, 4, 3, 3]).items():
    for s, v in zip(SC, vals):
        x = R.loc[R.Scenario == s, "Fix"]
        val = dict(median=x.median(), sd=x.std(), min=x.min(), max=x.max())[k]
        check("Ch5 descriptives (logs)", f"Corrections {k} {s}", v, val,
              tol=.01 if k != "sd" else None)
for s, v in zip(SC, [.004, .001, .001, .001]):
    x = R.loc[R.Scenario == s, "Fix"]
    check("Ch5 normality (logs)", f"Corrections Shapiro p {s}", v, stats.shapiro(x).pvalue,
          tol=.0015 if v == .001 else None)

csv_fix = d.set_index("PID")[[f"Fix_{s}" for s in SC]]
log_fix = R.pivot(index="PID", columns="Scenario", values="Fix")
n_diff = int((csv_fix.values != log_fix.values).sum())
print(f"Cells where Fix_* in the JASP file differs from the log: {n_diff} of 112")
check("Data quality", "Fix_* columns in JASP file equal log values", "yes",
      "yes" if n_diff == 0 else f"no - {n_diff} of 112 cells differ")

print("\nHospital screw failure")
for col in ["human_top_robot_screw", "any_human_top_robot_screw"]:
    sub = R[R[col]]
    print(f"{col}: runs={len(sub)}, runs with a hospital-screw fix={int((sub.hosp_fix > 0).sum())}")
sub = R[R.any_human_top_robot_screw]
check("Ch5 RQ1 qualitative (logs)", "runs: human placed hospital top, robot screwed", 91, len(sub), tol=0)
check("Ch5 RQ1 qualitative (logs)", "of these, runs with a failed hospital-screw inspection", 34,
      int((sub.hosp_fix > 0).sum()), tol=0)
rb = R[R.robot_all_hospital]
check("Ch5 RQ1 qualitative (logs)", "runs where robot did top and screws", 5, len(rb), tol=0)
check("Ch5 RQ1 qualitative (logs)", "corrections in those runs", 0, int((rb.hosp_fix > 0).sum()), tol=0)

print("\nMean preference score per flexible task (Figure fig_task_means)")
tm = T.groupby("Task").Score.agg(["mean", "std", "median"]).sort_values("mean")
print(tm.round(2))
check("Ch5 RQ3 (logs)", "lowest task mean", 3.61, tm["mean"].min())
check("Ch5 RQ3 (logs)", "highest task mean", 4.50, tm["mean"].max())
check("Ch5 RQ3 (logs)", "overall task mean", 4.00, T.Score.mean())
low = sorted(tm.index[np.isclose(tm["mean"], tm["mean"].min())])
high = sorted(tm.index[np.isclose(tm["mean"], tm["mean"].max())])
check("Ch5 RQ3 (logs)", "tasks with lowest mean", "Dovetail_top, Snap_top", ", ".join(low))
check("Ch5 RQ3 (logs)", "tasks with highest mean", "Bridge_triangle_roof, Hospital_base", ", ".join(high))

# compare category means from the logs with the Type_* columns in the JASP file
CAT = {"Type_Tight_insertion": ["Wheel"], "Type_Screwing": SCREWS,
       "Type_Pressing": ["Snap_middle", "Snap_top"], "Type_Two_handed": ["Dovetail_top"]}
CAT["Type_Loose_insertion"] = [t for t in T.Task.unique() if t not in sum(CAT.values(), [])]
P = T.pivot(index="PID", columns="Task", values="Score")
for c, tl in CAT.items():
    calc = P[tl].mean(axis=1).round(2)
    jasp = d.set_index("PID")[c].round(2)
    nd = int((abs(calc - jasp) > .051).sum())
    print(f"{c}: {len(tl)} tasks; participants where log mean != JASP column: {nd}")
    check("Data quality", f"{c} equals mean of its {len(tl)} task scores", "yes",
          "yes" if nd == 0 else f"no - {nd} participants differ")

old = pd.read_csv(OUT / "check_vs_thesis.csv")
old = old[~old.section.str.contains(r"\(logs\)|Data quality")]
pd.concat([old, pd.DataFrame(checks)]).to_csv(OUT / "check_vs_thesis.csv", index=False)
print("\n", pd.DataFrame(checks).match.value_counts().to_dict())
print(pd.DataFrame(checks).query("match=='CHECK'").to_string())
