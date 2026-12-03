import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import TaskSequenceView from "./components/TaskSequenceView";
import HumanInstruction from "./components/HumanInstruction";
import axios from "axios";
import "./App.css";
import TopBar, { SCENARIOS } from "./components/TopBar";
import RobotCommunicator from "./components/RobotCommunicator";
import { InspectionPrompt, INSPECTION_GROUPS, TASK_TO_INSPECTION_KEY } from "./components/InspectionChecklist";

/* ── Allocation algorithm ── */
function topoSort(tasks, deps) {
  const inDeg={},adj={};
  tasks.forEach(t=>{inDeg[t.id]=0;adj[t.id]=[];});
  tasks.forEach(t=>(deps[t.id]||[]).forEach(d=>{inDeg[t.id]++;if(adj[d])adj[d].push(t.id);}));
  const q=tasks.filter(t=>inDeg[t.id]===0).map(t=>t.id),res=[];
  while(q.length){const cur=q.shift();res.push(cur);(adj[cur]||[]).forEach(n=>{if(--inDeg[n]===0)q.push(n);});}
  return res;
}
function buildDeps(tasks,taskDeps){
  const n2i=Object.fromEntries(tasks.map(t=>[t.name,t.id]));
  const deps=Object.fromEntries(tasks.map(t=>[t.id,[]]));
  if(taskDeps&&taskDeps.dependencies){Object.entries(taskDeps.dependencies).forEach(([tn,dns])=>{const tid=n2i[tn];if(!tid)return;deps[tid]=(dns||[]).map(dn=>n2i[dn]).filter(Boolean);});}
  return deps;
}

// ── Seeded tie-break shuffle ────────────────────────────────────────────────
// Randomises the ORDER two independent, equally-ready tasks get offered in —
// e.g. whether Hospital_base or Triangle comes first when both have zero
// dependencies and either is a perfectly valid starting point. This NEVER
// touches which agent a task is assigned to (that's wTime/wPref, completely
// separate) and NEVER violates a real dependency (a task can only become a
// tie-break candidate once its actual prerequisites — checked independently
// via the deps map — are already finished). It only decides which of several
// simultaneously-valid options is offered first.
//
// Deterministic hash → seeded PRNG, so it's reproducible (auditable from
// participantId+scenarioId alone, not opaque randomness) and STABLE across
// page refreshes / re-polls within the same participant's same scenario run
// — it only changes if the participant or the scenario changes, so a
// mid-scenario reload can't reshuffle a run out from under someone.
function hashSeed(str){
  let h = 2166136261;
  for(let i=0;i<str.length;i++){
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed){
  let a = seed;
  return function(){
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Shuffles a list of task ids using a seed string (e.g. "P010|C"). Same seed
// always produces the same permutation — different participant or different
// scenario, different permutation. Used purely as a tie-break list, never as
// the dependency graph itself (see simulate()/computeOptimalAllocation: the
// actual precedence constraints are enforced separately via the deps map).
function seededShuffle(ids, seedStr){
  const rnd = mulberry32(hashSeed(seedStr));
  const arr = ids.slice();
  for(let i=arr.length-1;i>0;i--){
    const j = Math.floor(rnd()*(i+1));
    [arr[i],arr[j]] = [arr[j],arr[i]];
  }
  return arr;
}
function simulate(alloc,order,deps,id2t){
  // Opportunistic list-scheduling: each agent (Human/Robot) always works on the
  // highest-priority task assigned to them whose dependencies are already
  // finished — NOT necessarily the next task in `order`. If an agent's
  // "next" task is blocked (waiting on the other agent), it skips ahead to
  // any independent/ready task instead of idling — e.g. Museum, which has
  // no dependency, fills otherwise-wasted wait time in Scenarios A/B.
  // `order` (topological) still supplies the tie-break priority so behaviour
  // stays deterministic and dependency-respecting.
  const priority={}; order.forEach((id,i)=>{priority[id]=i;});
  const remaining=new Set(order);
  const finish={},af={Human:0,Robot:0};
  let guard=order.length*2+5; // safety valve against unexpected cycles
  while(remaining.size && guard-->0){
    let progressed=false;
    for(const a of ["Human","Robot"]){
      let best=null,bestDd=Infinity,bestP=Infinity;
      for(const tid of remaining){
        if(alloc[tid]!==a) continue;
        const ready=(deps[tid]||[]).every(d=>finish[d]!==undefined);
        if(!ready) continue;
        const dd=Math.max(0,...(deps[tid]||[]).map(d=>finish[d]||0));
        const waitNeeded=Math.max(0,dd-af[a]); // 0 = can start right now, no idling
        const bestWaitNeeded=Math.max(0,bestDd-af[a]);
        // Prefer whichever task needs the least additional wait (0 beats any wait);
        // tie-break by topo priority for determinism.
        if(best===null || waitNeeded<bestWaitNeeded ||
           (waitNeeded===bestWaitNeeded && priority[tid]<bestP)){
          best=tid; bestDd=dd; bestP=priority[tid];
        }
      }
      if(best===null) continue;
      const t=id2t[best],dd=bestDd,s=Math.max(af[a],dd);
      // Use the realistic, restored human time where available (same time
      // model computeOptimalAllocation's internal search already uses) —
      // NOT the shorter baseline time_human alone. Using a different, faster
      // time model here than the one the allocation decision was actually
      // made with caused every REPORTED metric (makespan, efficiency ratio,
      // time-violation %) to silently disagree with the real decision —
      // e.g. a more human-heavy allocation could be mis-reported as faster
      // than it actually runs, purely because this function underestimated
      // human task time while the allocator itself did not.
      const tH = a==="Human" ? (Number(t.time_human_real || t.time_human)||0) : (Number(t.time_robot)||0);
      finish[best]=s+tH;
      af[a]=finish[best];
      remaining.delete(best);
      progressed=true;
    }
    if(!progressed) break; // remaining tasks are unreachable (shouldn't happen with a valid DAG)
  }
  return Math.max(...Object.entries(finish).filter(([id])=>id2t[id]?.name!=="Inspection").map(([,v])=>v));
}

// ── Optimal makespan allocation for the flexible task set ──────────────────
// Finds the Human/Robot split that minimises total collaboration time, using
// the SAME opportunistic scheduler as simulate() (so dependencies are
// respected and an idle agent can fill gaps with an independent task).
//
// For up to 20 flexible tasks this brute-forces EVERY possible 2^n split and
// returns the true global optimum — not a local optimum from a biased
// starting point, and never influenced by task-ID/spreadsheet order. This
// runs in well under a second (typed-array inner loop) for the task counts
// this study uses (~18 flexible tasks → 262,144 combinations).
//
// For larger task sets (future-proofing, if more tasks are ever added past
// the brute-force threshold) it falls back to a multi-start hill-climb,
// which is still meaningfully better than a single greedy start.
function computeOptimalAllocation(N, base, id2t, order, deps, wTime=1.0, wPref=0.0, prefScores={}, msCeiling=null, minHighPrefOnRobot=0, protectMaxScore=false, avoidMask=null){
  // ─────────────────────────────────────────────────────────────────────────
  // UNIFIED allocation engine used by ALL scenarios (A, B, C).
  //
  // For every possible Human/Robot split of the flexible tasks, compute a
  // WEIGHTED COST for that split:
  //
  //   For each flexible task assigned to Human:
  //     cost_H = wTime × T̄_H  +  wPref × (1 - pref/8)
  //   For each flexible task assigned to Robot:
  //     cost_R = wTime × T̄_R  +  wPref × 0.5
  //
  //   total_cost(split) = Σ cost_of_assigned_agent for each flexible task
  //                     + makespan_penalty (time to finish everything)
  //
  // The split with the lowest total_cost wins.
  //
  // Scenario A: wTime=1.0, wPref=0.0 → pure makespan minimisation
  // Scenario B: wTime=0.8, wPref=0.2 → 80% time, 20% preference
  // Scenario C: wTime=0.4, wPref=0.6 → 40% time, 60% preference
  //
  // T̄_R = task.time_robot from Excel
  // pref = participant score 0-8 (high = human wants it = low human cost)
  // ─────────────────────────────────────────────────────────────────────────
  const n = N.length;
  if(n === 0) return {...base};

  const BRUTE_FORCE_LIMIT = 20;
  if(n <= BRUTE_FORCE_LIMIT){
    const m = order.length;
    const idxOf = {}; order.forEach((id,i)=>{idxOf[id]=i;});
    const th = new Float64Array(m), tr = new Float64Array(m);
    order.forEach((id,i)=>{
      // Use realistic human time (pilot mean + instruction reading overhead)
      // stored as time_human_real in tasks.xlsx. This ensures the allocation
      // accounts for actual participant speed, not just fast pilot conditions.
      th[i] = Number(id2t[id].time_human_real || id2t[id].time_human) || 0;
      tr[i] = Number(id2t[id].time_robot) || 0;
    });
    const depIdx = order.map(id => (deps[id]||[]).map(d=>idxOf[d]));
    const isRobotBase = new Uint8Array(m);
    order.forEach((id,i)=>{ if(base[id]==="Robot") isRobotBase[i]=1; });
    const flexIdx = N.map(id=>idxOf[id]);
    // Preference scores used in the constraint check below (inside mask loop).
    // MAX_SCORE = 8 (scores are 0–8, used twice across flexible tasks).
    const MAX_SCORE = 8;
    const inspectionIdx = order.findIndex(id=>id2t[id]?.name==="Inspection");

    const finish = new Float64Array(m);
    const doneFlag = new Uint8Array(m);
    const isRobot = new Uint8Array(m);

    const pickNext = (wantRobot, af) => {
      let best=-1, bestDd=0, bestWait=Infinity;
      for(let i=0;i<m;i++){
        if(doneFlag[i] || (isRobot[i]?1:0) !== (wantRobot?1:0)) continue;
        const dl = depIdx[i];
        let ready=true, dd=0;
        for(let j=0;j<dl.length;j++){
          if(!doneFlag[dl[j]]){ ready=false; break; }
          if(finish[dl[j]]>dd) dd=finish[dl[j]];
        }
        if(!ready) continue;
        const wait = dd>af ? dd-af : 0;
        if(best===-1 || wait<bestWait){ best=i; bestDd=dd; bestWait=wait; }
      }
      return best===-1 ? null : {best,bestDd};
    };

    // ── Unified weighted cost — brute force over all splits ──────────────
    //
    // For every possible split, compute a COMBINED COST:
    //
    //   cost(split) = wTime  × normalised_makespan
    //               + wPref  × normalised_preference_violation
    //
    // Both components normalised to [0,1] across all splits so weights are real.
    //
    // normalised_makespan:
    //   The simulated parallel makespan for this split, scaled so the fastest
    //   split = 0 and the slowest = 1.
    //   → wTime=1.0 (A): only makespan matters — picks fastest split.
    //
    // normalised_preference_violation:
    //   For each task assigned to Robot: violation = score/8
    //   (high score → human wanted it → high violation if given to robot)
    //   For each task assigned to Human: violation = (8-score)/8
    //   (low score → human didn't want it → high violation if kept by human)
    //   Sum across all flexible tasks, scaled to [0,1].
    //   → wPref=0.2 (B): 20% of cost comes from preference violations.
    //     High-scored tasks pull toward human even if slightly slower.
    //   → wPref=0.6 (C): 60% preference — more high-scored tasks move to human.
    //
    // Result: A=fastest, B=mostly fast but protects preferred tasks,
    //         C=equally time and preference, D=pure preference (separate logic).
    //
    const total = 1<<n;

    // Pass 1: collect raw makespan and preference violation for every split
    const makespans = new Float64Array(total);
    const prefViols  = new Float64Array(total);
    const highPrefOnRobot = new Int16Array(total); // count of robot tasks scored ≥4, per mask
    const maxScoreOnRobot = new Int16Array(total);  // count of robot tasks scored ==8 (the participant's absolute top preference), per mask
    const minScoreOnHuman = new Int16Array(total);  // count of HUMAN tasks scored ==0 (the participant's absolute bottom preference) — symmetric counterpart to maxScoreOnRobot
    // Per-agent finish time for every split — lets Pass 2 prefer the most
    // BALANCED split whenever two splits tie on cost, instead of picking
    // arbitrarily (whichever mask happens to be enumerated first). This is
    // what guarantees Scenario A never settles for "technically fastest but
    // one agent idle/finished long before the other" when an equally-fast,
    // better-balanced alternative exists.
    const humanFinishArr = new Float64Array(total);
    const robotFinishArr = new Float64Array(total);

    for(let mask=0; mask<total; mask++){
      finish.fill(0); doneFlag.fill(0); isRobot.set(isRobotBase);
      for(let k=0;k<n;k++){ if(mask & (1<<k)) isRobot[flexIdx[k]] = 1; }
      let remaining=m, afH=0, afR=0;
      while(remaining>0){
        let progressed=false;
        const h=pickNext(false,afH);
        if(h){const s=afH>h.bestDd?afH:h.bestDd;finish[h.best]=s+th[h.best];afH=finish[h.best];doneFlag[h.best]=1;remaining--;progressed=true;}
        const r=pickNext(true,afR);
        if(r){const s=afR>r.bestDd?afR:r.bestDd;finish[r.best]=s+tr[r.best];afR=finish[r.best];doneFlag[r.best]=1;remaining--;progressed=true;}
        if(!progressed) break;
      }
      let ms=0;
      for(let i=0;i<m;i++){if(i===inspectionIdx)continue;if(finish[i]>ms)ms=finish[i];}
      makespans[mask]=ms;
      humanFinishArr[mask]=afH;
      robotFinishArr[mask]=afR;

      // Robot score sum: total preference score of robot-assigned flexible tasks.
      // Lower = better (robot has low-scored tasks = human kept preferred ones).
      // This is what wPref minimises in B and C.
      // For A (wPref=0, empty prefScores) this is computed but never used.
      let rss=0, highPrefCount=0, maxScoreCount=0, minScoreHumanCount=0;
      for(let k=0;k<n;k++){
        if((mask>>k)&1){
          const sc = prefScores[N[k]] !== undefined ? Number(prefScores[N[k]]) : 0;
          rss += sc;
          if(sc >= 5) highPrefCount++; // above neutral — C must trade at least one genuinely preferred task to robot
          if(sc === 8) maxScoreCount++; // the participant's single strongest preference value
        } else {
          const sc = prefScores[N[k]] !== undefined ? Number(prefScores[N[k]]) : 0;
          if(sc === 0) minScoreHumanCount++; // task the participant most wanted the ROBOT to do, but this mask kept it on human
        }
      }
      prefViols[mask]=rss;
      highPrefOnRobot[mask]=highPrefCount;
      maxScoreOnRobot[mask]=maxScoreCount;
      minScoreOnHuman[mask]=minScoreHumanCount;
    }

    // Normalise both to [0,1]
    let msMin=Infinity, msMax=-Infinity, pvMin=Infinity, pvMax=-Infinity;
    for(let mask=0;mask<total;mask++){
      if(makespans[mask]<msMin) msMin=makespans[mask];
      if(makespans[mask]>msMax) msMax=makespans[mask];
      if(prefViols[mask]<pvMin) pvMin=prefViols[mask];
      if(prefViols[mask]>pvMax) pvMax=prefViols[mask];
    }
    const msRange=msMax-msMin||1;
    const pvRange=pvMax-pvMin||1;

    // Pass 2: pick the best mask.
    //
    // Mode A (msCeiling=null, minHighPrefOnRobot=0): plain weighted blend,
    //   tie-broken toward the most BALANCED split (see below). wPref=0 for
    //   Scenario A (pure minimum makespan); B uses this too.
    //
    // Mode C (msCeiling=null, minHighPrefOnRobot=1): same weighted blend,
    //   but restricted to splits where the robot keeps at least one
    //   human-preferred (score ≥4) task — see the constrained branch below.
    //   This guarantees C is never identical to D (D only ever takes
    //   score 0-3 tasks), while still choosing the cheapest such split.
    //
    // Mode B/C-floor (msCeiling set): CURRENTLY UNUSED — kept for reference.
    //   An earlier version of B/C used this instead of the weighted blend:
    //   a hard efficiency-floor constraint (only consider splits within
    //   msCeiling) + pure preference-minimisation among eligible splits.
    //   It guaranteed B/C could never coincide with D, but produced fewer
    //   robot tasks than felt right in practice, so it was reverted back to
    //   the softer weighted blend below. computeAllocation no longer passes
    //   a non-null msCeiling — this branch is only reachable if a future
    //   caller opts back into it.
    let bestMask=-1;
    if(msCeiling !== null){
      let bestPv=Infinity, bestMs=Infinity;
      for(let mask=0;mask<total;mask++){
        if(makespans[mask] > msCeiling) continue; // violates efficiency floor
        if(prefViols[mask] < bestPv || (prefViols[mask]===bestPv && makespans[mask]<bestMs)){
          bestPv=prefViols[mask]; bestMs=makespans[mask]; bestMask=mask;
        }
      }
      // Safety net: nothing satisfied the ceiling (shouldn't happen — A's
      // own optimal makespan always qualifies for any floor ≤ 100%).
      if(bestMask===-1){
        for(let mask=0;mask<total;mask++){
          if(bestMask===-1 || makespans[mask]<makespans[bestMask]) bestMask=mask;
        }
      }
    } else {
      let bestCost=Infinity, bestPvTie=Infinity, bestImbalance=Infinity;
      // When minHighPrefOnRobot > 0 (Scenario C), only consider masks that
      // send at least that many human-preferred (score ≥4) tasks to the
      // robot anyway, for the sake of time efficiency. This guarantees C's
      // robot set always includes at least one task D would NEVER assign to
      // the robot (D only ever takes score 0-3) — so C can never collapse
      // into D's exact choice, while still picking the lowest-cost option
      // among the allocations that satisfy this.
      //
      // When protectMaxScore is true (B and C), NEVER consider a mask that
      // assigns any score-8 (the participant's single strongest preference
      // value) task to the robot, OR keeps any score-0 (their single
      // strongest "robot should do this" value) task on the human. Without
      // this, a task where one agent is dramatically faster can end up
      // ALWAYS assigned to that agent regardless of score — even at the
      // most extreme possible preference value — which means every
      // participant would see an identical outcome for that task no matter
      // how they scored it. This guarantees a participant's two strongest,
      // most unambiguous choices are never silently overridden purely by a
      // time saving, so real inter-participant variation always shows up on
      // at least the most strongly preferred/dispreferred tasks.
      // avoidMask (Scenario C only): the exact split Scenario B would have
      // picked for this same participant. Skipping it here is the B-vs-C
      // counterpart of the minHighPrefOnRobot guard above — without it nothing
      // stops the 80/20 and 40/60 blends from landing on the identical split
      // when the cost landscape doesn't pull them apart enough (confirmed
      // happening for real participants — B and C came back byte-identical).
      let sawAnyConstrained = false;
      for(let mask=0;mask<total;mask++){
        if(minHighPrefOnRobot>0 && highPrefOnRobot[mask]<minHighPrefOnRobot) continue;
        if(protectMaxScore && (maxScoreOnRobot[mask]>0 || minScoreOnHuman[mask]>0)) continue;
        if(avoidMask!==null && mask===avoidMask) continue;
        sawAnyConstrained = true;
        // Minimise normalised weighted cost (Scenario A only: wPref=0 → pure makespan)
        const cost = wTime*((makespans[mask]-msMin)/msRange)
                   + wPref*((prefViols[mask]-pvMin)/pvRange);
        const imbalance = Math.abs(humanFinishArr[mask]-robotFinishArr[mask]);
        // Tie-break chain: (1) lowest cost, (2) lowest preference violation,
        // (3) most BALANCED finish times between the two agents. Step (3) is
        // what stops the algorithm from arbitrarily settling on a technically
        // tied-for-fastest split where one agent finishes long before the
        // other — among equally good options, it explicitly prefers the one
        // that keeps both operators genuinely busy for a similar duration.
        if(cost<bestCost ||
           (cost===bestCost && prefViols[mask]<bestPvTie) ||
           (cost===bestCost && prefViols[mask]===bestPvTie && imbalance<bestImbalance)){
          bestCost=cost; bestPvTie=prefViols[mask]; bestImbalance=imbalance; bestMask=mask;
        }
      }
      // Safety net: constraint was infeasible (shouldn't happen with 18
      // flexible tasks) — fall back to the unconstrained best.
      if(!sawAnyConstrained){
        for(let mask=0;mask<total;mask++){
          const cost = wTime*((makespans[mask]-msMin)/msRange)
                     + wPref*((prefViols[mask]-pvMin)/pvRange);
          const imbalance = Math.abs(humanFinishArr[mask]-robotFinishArr[mask]);
          if(cost<bestCost ||
             (cost===bestCost && prefViols[mask]<bestPvTie) ||
             (cost===bestCost && prefViols[mask]===bestPvTie && imbalance<bestImbalance)){
            bestCost=cost; bestPvTie=prefViols[mask]; bestImbalance=imbalance; bestMask=mask;
          }
        }
      }

      // ── Near-optimal balance pass (Scenario A / pure time-optimisation only) ──
      // With continuous, real-valued task durations, two splits are almost
      // NEVER exactly cost-tied, so the imbalance tie-break above (line ~332)
      // essentially never fires in practice — Scenario A always settles on
      // the single global-minimum-makespan split even when a split that is
      // marginally slower (a fraction of a percent) would keep both agents
      // busy far more evenly and avoid one agent sitting idle for tens of
      // seconds while the other finishes the fixed human-only tail
      // (Bridge_rod_placement / Wheel_screw / Inspection).
      //
      // This only runs when wPref===0 (i.e. genuinely Scenario A, not B/C
      // which already blend in preference and have their own constraints) —
      // B/C/D are untouched. Among all splits whose makespan is within a
      // small tolerance of the TRUE minimum makespan (so it's still,
      // correctly, "the fast option" — not a materially slower one), pick
      // whichever is most BALANCED between Human and Robot finish times.
      // This keeps A's identity as a time-optimised scenario (per the study
      // design, "100% time-based optimisation") while no longer forcing the
      // single most lopsided global optimum onto every participant when a
      // near-identical-speed, much-better-balanced alternative exists.
      if(wPref === 0){
        // Scenario A balance pass: among all splits within 3% of the true
        // minimum makespan, prefer the one where human and robot finish at
        // the most similar time. A stays pure time-optimised; this just
        // avoids arbitrarily picking a technically-tied fastest split where
        // one agent is done long before the other.
        const msTolerance = Math.max(msMin * 0.03, 2); // 3% of optimal, floor 2s
        let bestBalMask = bestMask, bestBalImbalance = Infinity, bestBalMs = Infinity;
        for(let mask=0;mask<total;mask++){
          if(minHighPrefOnRobot>0 && highPrefOnRobot[mask]<minHighPrefOnRobot) continue;
          if(protectMaxScore && (maxScoreOnRobot[mask]>0 || minScoreOnHuman[mask]>0)) continue;
          if(makespans[mask] > msMin + msTolerance) continue; // stay near-optimal
          const imbalance = Math.abs(humanFinishArr[mask]-robotFinishArr[mask]);
          if(imbalance < bestBalImbalance ||
             (imbalance === bestBalImbalance && makespans[mask] < bestBalMs)){
            bestBalImbalance = imbalance; bestBalMs = makespans[mask]; bestBalMask = mask;
          }
        }
        bestMask = bestBalMask;
      }
    }

    // Safety net: guarantee robot has at least 1 task.
    // With time_human_real times the natural optimum always gives robot 7-9 tasks.
    const robotTasksInBest = N.filter((_,k) => bestMask & (1<<k)).length;
    if(robotTasksInBest === 0){
      // Find any mask with ≥1 robot task and minimum makespan
      let fbMs=Infinity, fbMask=-1;
      for(let mask=1;mask<total;mask++){
        if(makespans[mask]<fbMs){ fbMs=makespans[mask]; fbMask=mask; }
      }
      if(fbMask!==-1) bestMask=fbMask;
    }
    const alloc = {...base};
    for(let k=0;k<n;k++) alloc[N[k]] = (bestMask & (1<<k)) ? "Robot" : "Human";
    return alloc;
  }

  // ---- Fallback for task counts beyond the brute-force threshold ----
  const ms = (alloc) => simulate(alloc, order, deps, id2t);
  const starts = [];
  const greedy = {...base};
  N.forEach(id=>{ const t=id2t[id]; greedy[id] = (Number(t.time_robot)||999) <= (Number(t.time_human_real||t.time_human)||999) ? "Robot":"Human"; });
  starts.push(greedy);
  starts.push({...base, ...Object.fromEntries(N.map(id=>[id,"Human"]))});
  starts.push({...base, ...Object.fromEntries(N.map(id=>[id,"Robot"]))});
  for(let r=0;r<12;r++){
    const rs={...base};
    N.forEach(id=>{ rs[id]=Math.random()<0.5?"Human":"Robot"; });
    starts.push(rs);
  }
  let bestAlloc=null, bestMsFound=Infinity;
  for(const s0 of starts){
    const alloc={...s0};
    let improved=true;
    while(improved){
      improved=false;
      const cur=ms(alloc);
      for(const id of N){
        alloc[id]=alloc[id]==="Robot"?"Human":"Robot";
        if(ms(alloc)<cur){ improved=true; break; }
        alloc[id]=alloc[id]==="Robot"?"Human":"Robot";
      }
    }
    const finalMs=ms(alloc);
    if(finalMs<bestMsFound){ bestMsFound=finalMs; bestAlloc=alloc; }
  }
  // Safety net: at least 1 robot task
  if(N.length>0 && !N.some(id=>bestAlloc[id]==="Robot")){
    const fastestForRobot = N.map(id=>id2t[id]).reduce((a,t)=>(Number(t.time_robot)||999)<(Number(a.time_robot)||999)?t:a);
    bestAlloc[fastestForRobot.id]="Robot";
  }
  return bestAlloc;
}

function computeAllocation(tasks, taskScores, scenarioId, taskDeps, cachedTrueOptimalMs=null, participantId=""){
  const fixed = tasks.filter(t => t.fixedToHuman);
  const flex  = tasks.filter(t => !t.fixedToHuman);
  const id2t  = Object.fromEntries(tasks.map(t => [t.id, t]));
  const deps  = buildDeps(tasks, taskDeps);
  // IMPORTANT: this `order` feeds the brute-force cost/makespan search
  // (computeOptimalAllocation) and simulate()'s reported makespan — it must
  // stay the plain, deterministic topoSort output, NOT shuffled. Confirmed
  // by testing: shuffling it here changed Scenario A's chosen allocation
  // between participants (it must be identical for everyone, since A never
  // looks at preference), because the internal ready-task tie-break during
  // cost EVALUATION is order-sensitive, not just cosmetic. The participant-
  // visible order randomisation lives only in the live UI/queue layer
  // (nextHumanTask, the initial-task pick, and the robot queue send) —
  // applied AFTER the allocation is already fully and deterministically
  // decided, so it can never change who does what or any reported metric.
  const order = topoSort(tasks, deps);
  const pref  = t => { const s = taskScores[t.id]; return s !== undefined ? Number(s) : 4; };
  const base  = Object.fromEntries(fixed.map(t => [t.id, "Human"]));
  const N     = flex.map(t => t.id);

  // ── Training ────────────────────────────────────────────────────────────
  if(scenarioId === "T1")
    return tasks.map(t => ({...t, assignedTo:"Human", sliderValue:0}));
  if(scenarioId === "T2")
    return tasks.map(t => ({...t, assignedTo: t.fixedToHuman?"Human":"Robot", sliderValue: t.fixedToHuman?0:10}));
  if(scenarioId === "T3"){
    const R3 = new Set(["Hospital_base","Snap_buttom","Museum",
      "Hospital_green_screw",
      "Wheel_holder_brown_screw","Wheel_holder_blue_screw"]);
    // Hospital_orange_screw intentionally left OUT of R3 (robot's set) so it
    // goes to the human — T3 is meant to demonstrate genuine collaboration,
    // and the human should experience at least one regular (screwdriver)
    // screwing task here too, not just the always-fixed locking screw.
    return tasks.map(t => ({...t,
      assignedTo: (!t.fixedToHuman && R3.has(t.name))?"Robot":"Human",
      sliderValue: (!t.fixedToHuman && R3.has(t.name))?10:0,
    }));
  }

  // ── Scenario D: pure preference threshold ───────────────────────────────
  // Score 0-3 → Robot.  Score 4-8 → Human.  No time consideration.
  if(scenarioId === "D"){
    // Score 0-3 → Robot (8 tasks: 0,0,1,1,2,2,3,3).
    // Score 4-8 → Human.
    // Fixed-to-human tasks always stay Human.
    // 0-3 represents tasks the human actively does not want to do.
    // 4+ represents neutral to preferred tasks — stay with human.
    return tasks.map(t => {
      if(t.fixedToHuman) return {...t, assignedTo:"Human", sliderValue:0};
      const score = taskScores[t.id] !== undefined ? Number(taskScores[t.id]) : 5;
      return score <= 3
        ? {...t, assignedTo:"Robot", sliderValue:10}
        : {...t, assignedTo:"Human", sliderValue:0};
    });
  }

  // ── Helper: preference score map by task ID ─────────────────────────────
  const prefById = Object.fromEntries(flex.map(t => [t.id, pref(t)]));

  // ══════════════════════════════════════════════════════════════════════
  // SCENARIOS A, B, C — minimum makespan (A) / weighted time-preference
  // blend (B, C). SCENARIO D — pure preference threshold (handled above).
  //
  // BASELINE: ms_all_human = how long assembly takes if human does ALL tasks.
  //   This is the reference — robot adds value by reducing this time.
  //
  // SCENARIO A: minimise makespan, unconstrained. No preference considered.
  //   This gives ms_A, the fastest possible time.
  //
  // SCENARIOS B & C: soft weighted-cost blend (see Step 3 below) —
  //   cost(split) = wTime × norm(makespan) + wPref × norm(preference cost).
  //   B = 80% time / 20% preference. C = 40% time / 60% preference, with an
  //   added constraint (Step 3) guaranteeing C never collapses onto D.
  //
  // SCENARIO D: pure preference threshold — score 0-3 → Robot, score 4-8 →
  //   Human. No time consideration at all.
  // ══════════════════════════════════════════════════════════════════════

  // Step 1: compute all-human makespan (robot does nothing)
  // This is the denominator for efficiency measurement.
  const allHumanAlloc = {...base, ...Object.fromEntries(N.map(id=>[id,"Human"]))};
  const ms_all_human = simulate(allHumanAlloc, order, deps, id2t);

  // Step 2: Scenario A — minimum makespan, no preference
  // (Only computed when actually needed — this brute force is expensive,
  // roughly ~1s over 2^18 splits, so B/C/D must NOT run it needlessly.)
  if(scenarioId === "A"){
    const allocA = computeOptimalAllocation(N, base, id2t, order, deps,
      1.0, 0.0, {} // wPref=0, empty scores: preference not accessed
    );
    return tasks.map(t=>({...t, assignedTo:allocA[t.id]??t.assignedTo,
      sliderValue:allocA[t.id]==="Robot"?10:0}));
  }

  // Step 3: Scenarios B and C — normalised weighted cost (soft blend)
  //
  // cost(split) = wTime × norm(makespan) + wPref × norm(robot_score_sum)
  // Both components normalised to [0,1] across all possible splits, so the
  // weights genuinely mean what they say (80/20, 40/60).
  //
  // B (wTime=0.8, wPref=0.2): 80% of the decision is time, 20% preference.
  // C (wTime=0.4, wPref=0.6): 40% of the decision is time, 60% preference.
  //
  // Reverted from the efficiency-floor-constrained version (hard time
  // ceiling + pure preference-minimisation within it) back to this softer
  // blend per direct feedback — the floor version's allocations felt worse
  // in practice, even though it guaranteed C could never coincide with D.
  //
  // C-only distinctness guard: with realistic (slower) human times, the
  // soft blend for C can converge onto the SAME split as D (or something
  // barely different from it) — both end up wanting the robot to take the
  // low-scored tasks, so there's nothing left pulling them apart. Force C
  // to keep at least one human-preferred (score ≥4) task on the robot
  // anyway, purely for time efficiency — this is a real, deliberate
  // trade-off C makes that D never would, keeping the two meaningfully
  // distinct without changing B or reintroducing the hard floor mechanism.
  const wTime = scenarioId==="B" ? 0.80 : 0.40;
  const wPref = scenarioId==="B" ? 0.20 : 0.60;
  // Keep minHighPrefOnRobot=1 for C — just enough to guarantee C never
  // collapses fully onto D (robot must take at least 1 preferred task),
  // but the actual spread comes naturally from the 40/60 weights.
  const minHighPrefOnRobot = scenarioId==="C" ? 1 : 0;

  // B-vs-C distinctness guard (Scenario C only): compute what B would have
  // picked for this same participant (same call B itself makes — 80/20,
  // protectMaxScore on, no extra constraint), then forbid C's search from
  // landing on that exact split. Confirmed against real participant data
  // that without this, B and C can come back byte-identical (they did for
  // one of the first 9 participants) — this is the same kind of guard
  // already in place to keep C from collapsing onto D, just aimed at B
  // instead. One-directional (only C is constrained, B is untouched) so
  // B's own definition/behaviour never changes.
  let avoidMask = null;
  if(scenarioId === "C"){
    const allocB = computeOptimalAllocation(N, base, id2t, order, deps, 0.80, 0.20, prefById, null, 0, false); // pure 80/20, no hard locks
    avoidMask = N.reduce((acc, id, k) => allocB[id]==="Robot" ? (acc | (1<<k)) : acc, 0);
  }

  // Neither B nor C use protectMaxScore — both are pure weighted blends.
  // The weights themselves (80/20 for B, 40/60 for C) naturally pull
  // high-scored tasks toward the human without hard-locking anything.
  // Only the minHighPrefOnRobot=1 guard on C remains, just to ensure
  // C never fully collapses onto D.
  const protectMaxScore = false;
  const allocBC = computeOptimalAllocation(N, base, id2t, order, deps, wTime, wPref, prefById, null, minHighPrefOnRobot, protectMaxScore, avoidMask);

  return tasks.map(t=>({...t, assignedTo:allocBC[t.id]??t.assignedTo,
    sliderValue:allocBC[t.id]==="Robot"?10:0}));
}


// Computes the TRUE optimal (Scenario A) makespan for this participant's
// actual task times — the correct reference baseline for "how much slower
// than optimal was this allocation". Expensive (~1s, full brute force over
// 2^18 splits) — callers should compute this ONCE per participant/session
// and cache it, not call it on every scenario.
function computeTrueOptimalMakespan(tasks, taskDeps, participantId="") {
  const fixed = tasks.filter(t => t.fixedToHuman);
  const flex  = tasks.filter(t => !t.fixedToHuman);
  const id2t  = Object.fromEntries(tasks.map(t => [t.id, t]));
  const deps  = buildDeps(tasks, taskDeps);
  // Deterministic order (see computeAllocation) — this baseline must be
  // identical for every participant, unaffected by the display-only shuffle.
  const order = topoSort(tasks, deps);
  const base  = Object.fromEntries(fixed.map(t => [t.id, "Human"]));
  const N     = flex.map(t => t.id);
  const allocA = computeOptimalAllocation(N, base, id2t, order, deps, 1.0, 0.0, {});
  return simulate(allocA, order, deps, id2t);
}

// Compute PV and time efficiency for a given allocation result
function computeMetrics(allocatedTasks, taskScores, scenarioId, taskDeps, trueOptimalMs=null, participantId="") {
  const flex    = allocatedTasks.filter(t => !t.fixedToHuman);
  const pref    = t => { const s = taskScores[t.id]; return s !== undefined ? Number(s) : 4; };
  const id2t    = Object.fromEntries(allocatedTasks.map(t => [t.id, t]));
  const deps    = buildDeps(allocatedTasks, taskDeps);
  // Deterministic order (see computeAllocation) — reported metrics (chosenMS,
  // msMin, Efficiency_Ratio inputs) must reflect only the real allocation,
  // never a per-participant display-tiebreak seed.
  const order   = topoSort(allocatedTasks, deps);

  // PV (Preference Violation): average score of robot-assigned tasks / 8.
  // Score is out of 8. High PV = robot got tasks human wanted (bad).
  // Low PV = robot got tasks human scored low (no violation).
  const MAX_SCORE = 8;
  const robotFlex = flex.filter(t => t.assignedTo === "Robot");
  const pv = robotFlex.length > 0
    ? robotFlex.reduce((s, t) => s + pref(t) / MAX_SCORE, 0) / robotFlex.length
    : 0;

  // Chosen makespan
  const chosenAlloc = Object.fromEntries(allocatedTasks.map(t => [t.id, t.assignedTo]));
  const chosenMS    = simulate(chosenAlloc, order, deps, id2t);

  // Optimal makespan: the TRUE global optimum (Scenario A's brute-force
  // result) when the caller supplies it — this is the only reference that
  // accounts for dependency/parallelism structure correctly. Falls back to
  // a rough per-task greedy guess if the true value isn't available yet
  // (e.g. before it's been cached for this participant), which can produce
  // misleadingly negative "time violation" numbers since it's not a real
  // optimum — a well-scheduled allocation can beat a naive greedy guess.
  const base = Object.fromEntries(
    allocatedTasks.filter(t => t.fixedToHuman).map(t => [t.id, "Human"])
  );
  let msMin;
  if (trueOptimalMs !== null && trueOptimalMs !== undefined) {
    msMin = trueOptimalMs;
  } else {
    const greedyAlloc = { ...base };
    flex.forEach(t => {
      const th = Number(t.time_human_real || t.time_human) || 999;
      const tr = Number(t.time_robot) || 999;
      greedyAlloc[t.id] = (tr < th) ? "Robot" : "Human";
    });
    msMin = simulate(greedyAlloc, order, deps, id2t);
  }

  // All-human makespan: how long if robot does nothing (worst case reference)
  const allHumanAlloc2 = {...base, ...Object.fromEntries(flex.map(t=>[t.id,"Human"]))};
  const msAllHuman = simulate(allHumanAlloc2, order, deps, id2t);

  const timeViolationPct = msMin > 0
    ? Math.round(((chosenMS - msMin) / msMin) * 100)
    : 0;

  return {
    pv:               Math.round(pv * 100),
    chosenMS,
    msAllHuman,
    msMin,
    timeViolationPct,
  };
}


function App({
  taskScores = {},
  participantId: participantIdProp = null,
  trainingOnly = false,
  scenarioOrder = ["A","B","C","D"],
  onTrainingComplete = null,
  onAllScenariosComplete = null,
}) {
  // Reset per-scenario metrics each time Apply is pressed for a new scenario
  const resetMetrics = () => {
    setExecutionTime(null);
    setPrefSatisfaction(null);
    setPvScore(null);
    setTimeEffLoss(null);
    setTimePenaltySec(null);
    setOptimalMS(null);
    setAwarenessScore(0);
    setInspectionErrors(0);
    setPendingInspections(new Set());
    setConfirmedInspections(new Set());
    setCompletedTaskAssignments({});
    setInspectionResults({});
    setPendingInspection(null);
    setInspectionQueue([]);
    setTriggeredInspections(new Set());
    setScenarioResults({});
    setHumanTimeS(0);
    setRobotTimeS(0);
    setHumanWaitS(0);
    setRobotWaitS(0);
    robotTimedTasksRef.current = new Set();
    taskActualDurationsRef.current = {};
    lastAgentFinishRef.current = { Human: 0, Robot: 0 };
    try { localStorage.removeItem("taskMind_inspections"); } catch {}
  };
  const [selectedScenario, setSelectedScenario] = useState("");
  const [allocationConfirmed, setAllocationConfirmed] = useState(false);
  // Timestamp of when the allocation was confirmed (Apply + Confirm) — used to
  // measure Time_Allocation_to_Start_s (how long between confirming the split
  // and actually pressing Start) in the scenario log.
  const [allocationConfirmedAt, setAllocationConfirmedAt] = useState(null);
  const [completedScenarios, setCompletedScenarios] = useState(new Set());
  // Note: completedScenarios is NOT persisted in localStorage — it resets each session.
  const markScenarioComplete = (scenarioId) => {
    setCompletedScenarios(prev => {
      const next = new Set(prev);
      next.add(scenarioId);
      return next;
    });
  };

  // Reset all execution state when the user picks a new scenario
  const resetForNewScenario = React.useCallback(() => {
    setApplied(false);
    setStartPressed(false);
    setRobotStarted(false);
    setRobotPaused(false);
    setRobotFinished(false);
    setRobotInitialized(false);
    setRobotMessage("");
    setCurrentHumanStep(0);
    setCurrentHumanTaskName(null);
    setFinished(false);
    setFinishedTasks({ human_finished: [], robot_finished: [], all_finished: [] });
    setCurrentRobotTask(null);
    setExecutedRobotTasks([]);
    setIsRobotRunning(false);
    setCurrentTaskBlocked(false);
    setBlockedTaskMessage("");
    setAllocationConfirmed(false);
    setAllocationConfirmedAt(null);
    setAllocationTime(null);
    setStartTime(null);
    setLiveElapsed(null);
    setPrefSatisfaction(null);
    setPvScore(null);
    setOptimalMS(null);
    setTimeEffLoss(null);
    setExecutionTime(null);
    if (timerIntervalRef.current) { clearInterval(timerIntervalRef.current); timerIntervalRef.current = null; }
    // Reset backend dependencies
    axios.post("http://127.0.0.1:8000/reset-dependencies").catch(()=>{});
    // Reload tasks fresh
    fetch("http://localhost:8000/tasks")
      .then(r => r.json())
      .then(data => {
        setTasks(data.map(t => ({
          ...t,
          assignedTo: t.fixedToHuman ? "Human" : "Unassigned",
          sliderValue: t.fixedToHuman ? 8 : 4
        })));
      }).catch(()=>{});
  }, []);
  const [taskDependencies, setTaskDependencies] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [currentHumanStep, setCurrentHumanStep] = useState(0);
  // FIX BUG 1+2: track the ready task by name (from backend), not by array index.
  // The backend's get_current_human_task() skips blocked tasks and returns the
  // first task whose dependencies are satisfied — enabling out-of-order execution
  // and true parallelism (e.g. Robot can do Museum while Human does Hospital base).
  const [currentHumanTaskName, setCurrentHumanTaskName] = useState(null);
  const [finished, setFinished] = useState(false);
  const [currentRobotTask, setCurrentRobotTask] = useState(null);
  const [robotWaitingForHuman, setRobotWaitingForHuman] = useState(null); // task name robot is waiting on
  const [executedRobotTasks, setExecutedRobotTasks] = useState([]);
  const [isRobotRunning, setIsRobotRunning] = useState(false);
  const [robotStarted, setRobotStarted] = useState(false);
  const [allocationTime, setAllocationTime] = useState(null);
  const [startTime, setStartTime] = useState(null);
  const [participantId, setParticipantId] = useState(participantIdProp);
  const [taskMode, setTaskMode] = useState("");
  const [taskOrder, setTaskOrder] = useState("");
  const [showTaskPopup, setShowTaskPopup] = useState(false);
  const [currentTask, setCurrentTask] = useState(null);
  const [userAnswer, setUserAnswer] = useState("");
  const [applied, setApplied] = useState(false);
  const [startPressed, setStartPressed] = useState(false);
  const [robotPaused, setRobotPaused] = useState(false);
  const [robotFinished, setRobotFinished] = useState(false);
  const [awarenessScore, setAwarenessScore]     = useState(0);
  const [inspectionErrors, setInspectionErrors] = useState(0);
  const [msAllHumanBaseline, setMsAllHumanBaseline] = useState(null); // items found wrong during inspection
  // Inspection popup state — lifted out of HumanInstruction so it survives
  // re-renders, blocked states, and component remounts between scenarios.
  const [pendingInspection, setPendingInspection] = useState(null);
  // Queue of inspections waiting to show — next one displays only after current is confirmed
  const [inspectionQueue, setInspectionQueue] = useState([]);

  // Enqueue an inspection: show immediately if nothing is pending,
  // otherwise add to queue. Next item dequeues when current is confirmed.
  const enqueueInspection = (name) => {
    setPendingInspection(cur => {
      if (cur === null) return name;       // nothing showing → show now
      setInspectionQueue(q =>             // something showing → queue it
        q.includes(name) ? q : [...q, name]
      );
      return cur;                          // keep current
    });
  };
  const [triggeredInspections, setTriggeredInspections] = useState(new Set()); // already triggered
  // Inspection state — declared BEFORE useEffect that references it
  const [pendingInspections,   setPendingInspections]   = useState(new Set());
  const [completedTaskAssignments, setCompletedTaskAssignments] = useState({}); // taskName→assignedTo
  const [inspectionResults, setInspectionResults] = useState({}); // taskName→{itemStates,fixedCount}
  const [confirmedInspections, setConfirmedInspections] = useState(() => {
    try {
      const saved = localStorage.getItem("taskMind_inspections");
      return saved ? new Set(JSON.parse(saved)) : new Set();
    } catch { return new Set(); }
  });

  const [gameVisible, setGameVisible] = useState(false);
  const [scenarioResults, setScenarioResults] = useState({});

  // Clear inspection state whenever a new participant starts (participantIdProp changes)
  React.useEffect(() => {
    setPendingInspections(new Set());
    setConfirmedInspections(new Set());
    setInspectionResults({});
    try { localStorage.removeItem("taskMind_inspections"); } catch {}
  }, [participantIdProp]);

  // Keep internal participantId state in sync with the prop. This is a
  // defensive backstop: participantId must never silently drift to null/NOID
  // while a real ID was supplied, since every log write keys off this value.
  React.useEffect(() => {
    if (participantIdProp && participantIdProp !== participantId) {
      setParticipantId(participantIdProp);
    }
  }, [participantIdProp]); // eslint-disable-line react-hooks/exhaustive-deps
  const [showThankYou, setShowThankYou] = useState(false);
  // Post-scenario questionnaire (filled after each scenario)
  const [showQuestionnaire, setShowQuestionnaire] = useState(false);
  const [questionnaireData, setQuestionnaireData] = useState({});

  // Persist confirmed inspections to localStorage whenever they change
  React.useEffect(() => {
    try {
      localStorage.setItem("taskMind_inspections", JSON.stringify([...confirmedInspections]));
    } catch {}
  }, [confirmedInspections]);
  const [executionTime, setExecutionTime]       = useState(null); // seconds, set when all done
  const [liveElapsed,   setLiveElapsed]         = useState(null); // seconds, ticking while running
  const timerIntervalRef = React.useRef(null);
  // Tracks which robot-finished tasks we've already timed/logged, so repeated
  // polling doesn't re-log the same completion or reset the "last finished" time.
  const robotTimedTasksRef = React.useRef(new Set());
  // Caches the TRUE optimal (Scenario A) makespan for this participant —
  // computed once (on whichever scenario is applied first) and reused as the
  // accurate reference for every other scenario's "Time vs Optimal" metric,
  // instead of paying the ~1s brute-force cost again or falling back to a
  // rough greedy guess that can produce nonsensical negative percentages.
  const trueOptimalMsRef = React.useRef(null);
  // Records the ACTUAL measured duration of every completed task this run
  // (not the planned/estimated time from tasks.xlsx) — taskName -> seconds.
  // Computed as the delta between this task's finish and the same agent's
  // previous task finish (or scenario start, for the agent's first task).
  // Sent to the backend so both the per-participant log AND the master log
  // can show real "how long did THIS task actually take" data, not just the
  // pre-experiment estimate.
  const taskActualDurationsRef = React.useRef({});
  const lastAgentFinishRef = React.useRef({ Human: 0, Robot: 0 });
  const [prefSatisfaction,   setPrefSatisfaction]   = useState(null);
  const [pvScore,           setPvScore]           = useState(null); // 0-100% preference violation
  const [timeEffLoss,       setTimeEffLoss]       = useState(null); // 0-100% time efficiency loss
  const [timePenaltySec,    setTimePenaltySec]    = useState(null); // extra seconds vs optimum
  const [optimalMS,         setOptimalMS]         = useState(null); // fastest possible makespan
  // Actual measured active-work durations (seconds since scenario start) —
  // when each agent's own LAST task finished. Independent of clock timestamps.
  const [humanTimeS, setHumanTimeS] = useState(0);
  const [robotTimeS, setRobotTimeS] = useState(0);
  // Accumulated seconds each agent spent BLOCKED waiting on the other —
  // built up ~every 2s (the polling interval) while the wait condition holds.
  const [humanWaitS, setHumanWaitS] = useState(0); // human waiting on robot
  const [robotWaitS, setRobotWaitS] = useState(0); // robot waiting on human
  const [robotMessage, setRobotMessage] = useState("");
  const [robotExecutionMessage, setRobotExecutionMessage] = useState("");
  const [currentTaskBlocked, setCurrentTaskBlocked] = useState(false);
  const [robotScrewdriving, setRobotScrewdriving] = useState(false); // robot tightening after human places screw
  const [blockedTaskMessage, setBlockedTaskMessage] = useState("");
  const [currentTaskOrder, setCurrentTaskOrder] = useState([]);
  const [currentBlockOrder, setCurrentBlockOrder] = useState([]);
  const [taskBlockMapping, setTaskBlockMapping] = useState({});
  const [savedBlockOrder, setSavedBlockOrder] = useState([]);

  const [isInitializingRobot, setIsInitializingRobot] = useState(false);
  const [robotInitialized, setRobotInitialized] = useState(false);

  const [finishedTasks, setFinishedTasks] = useState({
    human_finished: [],
    robot_finished: [],
    all_finished: []
  });
  
  // Check if both human and robot tasks are completely finished
  const areAllTasksFinished = useMemo(() => {
    const humanTasks = tasks.filter(task => task.assignedTo === "Human");
    const robotTasks = tasks.filter(task => task.assignedTo === "Robot");
    if (humanTasks.length === 0 && robotTasks.length === 0) return false;
    const humanFinished = humanTasks.length === 0 || finishedTasks.human_finished.length >= humanTasks.length;
    const robotFinished = robotTasks.length === 0 || finishedTasks.robot_finished.length >= robotTasks.length;
    return humanFinished && robotFinished;
  }, [tasks, finishedTasks]);

  const [saveEnabled, setSaveEnabled] = useState(() => {
    const stored = localStorage.getItem("saveEnabled");
    return stored === "true"; // default to false if not found
  });

  // Testing mode: when on, lets the experimenter skip ahead to the next
  // training/scenario/scoring/finish without completing the current one.
  // Defaults to OFF so real participant sessions always require completion.
  const [testingMode, setTestingMode] = useState(() => {
    const stored = localStorage.getItem("testingMode");
    return stored === "true";
  });
  const handleTestingToggle = () => {
    const newState = !testingMode;
    setTestingMode(newState);
    localStorage.setItem("testingMode", newState);
  };

  const secondaryTasks = useMemo(() => [
    { question: "12 + 7 - 5= ?", answer: "14" },
    { question: "15 × 3 = ?", answer: "45" },
    { question: "72 ÷ 8 = ?", answer: "9" },
    { question: "√81 = ?", answer: "9" },
    { question: "14 + 28 + 2 = ?", answer: "44" },
    { question: "5 × 25 = ?", answer: "125" },
    { question: "12 × 4 = ?", answer: "48" },
    { question: "72 ÷ 9 = ?", answer: "8" },
    { question: "125 ÷ 5 = ?", answer: "25" },
    { question: "35 + 12 - 7= ?", answer: "40" },
    { question: "46 + 7 - 5= ?", answer: "48" },
    { question: "√49 = ?", answer: "7" },
    { question: "17 × 3 = ?", answer: "51" },
    { question: "15 + 74 - 3 = ?", answer: "86" },
    { question: "18 × 6 = ?", answer: "108" },
    { question: "64 ÷ 8 = ?", answer: "8" },
    { question: "48 ÷ 12 = ?", answer: "4" },
    { question: "23 + 17 - 5 = ?", answer: "35" },
    { question: "52 + 19 - 8 = ?", answer: "63" },
    { question: "√81 = ?", answer: "9" },
    { question: "29 × 4 = ?", answer: "116" },
    { question: "36 ÷ 6 = ?", answer: "6" },
    { question: "14 × 7 = ?", answer: "98" },
    { question: "88 - 45 + 12 = ?", answer: "55" },
    { question: "95 - 36 + 7 = ?", answer: "66" },
    { question: "√100 = ?", answer: "10" },
    { question: "27 × 5 = ?", answer: "135" },
    { question: "56 ÷ 7 = ?", answer: "8" },
    { question: "12 × 12 = ?", answer: "144" },
    { question: "42 + 18 - 20 = ?", answer: "40" },
    { question: "63 ÷ 3 = ?", answer: "21" },
    { question: "16 × 9 = ?", answer: "144" },
    { question: "√49 = ?", answer: "7" },
    { question: "25 + 36 - 14 = ?", answer: "47" },

  ], []);

  const logEvent = useCallback(async (event, details = {}) => {
    const payload = {
      participantId: participantId || "NOID",
      scenario: selectedScenario || "",
      event,
      details
    };
    try {
      await axios.post("http://127.0.0.1:8000/log-event", payload);
    } catch (error) {
      console.error("Failed to log event:", error);
    }
  }, [participantId]);




  const handlePause = async () => {
    setRobotPaused(true);
    logEvent("Pause Button Pressed");
    try {
      // Pause both robot movement and task processing
      const [pauseResponse, pauseProcessingResponse] = await Promise.all([
        axios.get("http://127.0.0.1:8000/robot/pause"),
        axios.get("http://127.0.0.1:8000/robot/pause_processing")
      ]);
      console.log("✅ Pause response:", pauseResponse.data);
      console.log("✅ Pause processing response:", pauseProcessingResponse.data);
    } catch (error) {
      console.error("❌ Pause failed:", error);
      // Revert the state if pause failed
      setRobotPaused(false);
    }
  };


  const handleResume = async () => {
    setRobotPaused(false);
    logEvent("Resume Button Pressed");
    try {
      // Resume both robot movement and task processing
      const [resumeResponse, resumeProcessingResponse] = await Promise.all([
        axios.get("http://127.0.0.1:8000/robot/resume"),
        axios.get("http://127.0.0.1:8000/robot/resume_processing")
      ]);
      console.log("✅ Resume response:", resumeResponse.data);
      console.log("✅ Resume processing response:", resumeProcessingResponse.data);
    } catch (error) {
      console.error("❌ Resume failed:", error);
      // Revert the state if resume failed
      setRobotPaused(true);
    }
  };  

  const handleInitializeRobot = async () => {
    logEvent("Initialize Robot Button Pressed");
    setIsInitializingRobot(true);
    
    // Show immediate feedback
    setRobotMessage("Initializing robot...");
    
    try {
      const response = await axios.post("http://127.0.0.1:8000/robot/initialize", {
        taskMode: taskMode
      });
      console.log("✅ Initialize robot response:", response.data);
      
      if (response.data.status === "success") {
        setRobotMessage(response.data.message || "✅ Robot initialized and ready");
        setRobotInitialized(true);
      } else {
        setRobotMessage(`❌ Failed to initialize robot: ${response.data.message}`);
      }
    } catch (error) {
      console.error("❌ Initialize robot failed:", error);
      setRobotMessage("❌ Failed to initialize robot - connection error");
    } finally {
      // Reset the button state after 10 seconds
      setTimeout(() => {
        setIsInitializingRobot(false);
      }, 10000);
    }
  };


  const handleTaskOrderChange = (newOrder, blockOrder) => {
    setCurrentTaskOrder(newOrder);
    setCurrentBlockOrder(blockOrder);
    
    // Create a mapping of task names to their block names
    const mapping = {};
    blockOrder.forEach(block => {
      block.tasks.forEach(taskName => {
        mapping[taskName] = block.name;
      });
    });
    setTaskBlockMapping(mapping);
    
    console.log("🔍 Task order changed in App.js:", newOrder.map(t => t.name));
    console.log("🔍 Block order changed in App.js:", blockOrder.map(b => b.name));
    console.log("🔍 Task to block mapping:", mapping);
  };

  // Helper function to find which block a task belongs to
  const findTaskBlock = (taskName) => {
    // Use the mapping created from the TaskSequenceView component
    return taskBlockMapping[taskName] || taskName;
  };

  // Helper function to find which block a task belongs to based on task name
  const findTaskBlockFromName = (taskName) => {
    const taskNameLower = taskName.toLowerCase();
    
    // Map task names to their block names based on the actual task names from Excel
    if (taskNameLower.includes('hospital')) return 'Hospital';
    if (taskNameLower.includes('bridge')) return 'Bridge';
    if (taskNameLower.includes('snap')) return 'Snap';
    if (taskNameLower.includes('dovetail')) return 'Dovetail';
    if (taskNameLower.includes('wheel')) return 'Wheel';
    if (taskNameLower.includes('triangle')) return 'Triangle';
    if (taskNameLower.includes('museum')) return 'Museum';
    if (taskNameLower.includes('inspection')) return 'Inspection';
    
    // Default to task name if no match found
    console.warn(`⚠️ No block mapping found for task: ${taskName}`);
    return taskName;
  };

  const allTasksAssigned = tasks.every(
    (task) => task.assignedTo === "Human" || task.assignedTo === "Robot"
  );

  const handleSaveToggle = async () => {
    const newState = !saveEnabled;
    setSaveEnabled(newState);
    localStorage.setItem("saveEnabled", newState);

    if (newState && !participantId) {
      // Only claim a new ID if we don't already have one
      // Prevents double-increment if Save is toggled off then on again
      const newId = await claimNextParticipantId();
      setParticipantId(newId);
      setAllocationTime(Date.now());
    } else if (!newState) {
      setParticipantId(null);
      setAllocationTime(null);
    }
    // If toggling ON but already have an ID: keep existing ID, no increment
  };


  // Call POST /claim-participant-id — increments counter exactly once
  const claimNextParticipantId = async () => {
    try {
      const res = await axios.post("http://127.0.0.1:8000/claim-participant-id");
      return res.data.participantId;  // e.g. "P001"
    } catch (err) {
      console.error("Failed to claim participant ID:", err);
      return `P_ERR_${Date.now()}`;
    }
  };

  // Backwards-compat alias (used in handleSaveToggle below)
  const fetchNextParticipantId = claimNextParticipantId;


  const humanTasks = tasks.filter((t) => t.assignedTo === "Human");

  // FIX BUG 1+2: currentInstruction is now driven by currentHumanTaskName
  // (set from backend's get_current_human_task), NOT by currentHumanStep index.
  // This means: if Hospital base is blocked waiting on the robot, the frontend
  // automatically shows Museum (or any other dependency-free human task) instead
  // of locking the human in place. currentHumanStep is kept only for the
  // graphical progress bar in GraphicalTaskSequence.
  const currentInstruction = useMemo(() => {
    if (!robotStarted || humanTasks.length === 0 || finished) return null;

    // BUG 1 FIX: always compute the finished-set first and use it as a guard
    // in BOTH the primary and fallback paths. Without this, the primary path
    // could show a task whose name the backend returned but that was already
    // completed (e.g. Bridge roof shown again after being done) due to a brief
    // window where human_assigned_tasks still contains it.
    const allFinishedLower = new Set(
      (finishedTasks?.all_finished || []).map(n => n.trim().toLowerCase())
    );

    // Primary: use backend-driven ready-task name, but only if not already done
    if (currentHumanTaskName) {
      const nameLower = currentHumanTaskName.trim().toLowerCase();
      if (!allFinishedLower.has(nameLower)) {
        const task = humanTasks.find(
          t => t.name?.trim().toLowerCase() === nameLower
        );
        if (task) {
          const idx = humanTasks.indexOf(task);
          return { ...task, isLast: idx === humanTasks.length - 1 };
        }
      }
    }

    // Fallback: first unfinished human task by array order
    const next = humanTasks.find(
      t => !allFinishedLower.has(t.name?.trim().toLowerCase())
    );
    if (next) {
      const idx = humanTasks.indexOf(next);
      return { ...next, isLast: idx === humanTasks.length - 1 };
    }
    return null;
  }, [robotStarted, humanTasks, currentHumanTaskName, finished, finishedTasks]);

  const isLast = currentInstruction?.isLast ?? false;

  // Keep currentHumanStep in sync for GraphicalTaskSequence visual progress
  useEffect(() => {
    if (!currentInstruction) return;
    const idx = humanTasks.findIndex(
      t => t.name?.trim().toLowerCase() === currentInstruction.name?.trim().toLowerCase()
    );
    if (idx !== -1 && idx !== currentHumanStep) setCurrentHumanStep(idx);
  }, [currentInstruction]); // eslint-disable-line react-hooks/exhaustive-deps


  // Debug: Log humanTasks order when it changes
  useEffect(() => {
    console.log("Human tasks order:", humanTasks.map(t => ({ id: t.id, name: t.name })));
  }, [humanTasks]);

  // Debug: Log current instruction when it changes
  useEffect(() => {
    if (currentInstruction) {
      console.log("Current instruction:", {
        taskId: currentInstruction.id,
        taskName: currentInstruction.name,
        step: currentHumanStep,
        totalTasks: humanTasks.length,
        isLast: currentInstruction.isLast
      });
    }
  }, [currentInstruction, currentHumanStep, humanTasks.length]);


  useEffect(() => {
    fetch("http://localhost:8000/tasks")
      .then((res) => res.json())
      .then((data) => {
        console.log("Fetched tasks:", data);
        const updatedTasks = data.map(t => ({
          ...t,
          assignedTo: t.fixedToHuman ? "Human" : "Unassigned",
          sliderValue: t.fixedToHuman ? 8 : 4
        }));
        setTasks(updatedTasks);
        console.log("Updated tasks with fixedToHuman:", updatedTasks);
      })

      .catch((err) => {
        console.error("❌ Error fetching tasks:", err);
      });
    fetch("http://127.0.0.1:8000/get-task-dependencies")
      .then(r => r.json())
      .then(d => setTaskDependencies(d))
      .catch(() => {});
  }, []);


  // Poll robot execution message only — dependency blocking is handled
  // exclusively by fetchExecutionState which checks all_finished_tasks.
  // Removed: check-human-dependency and check-robot-dependency calls that
  // were setting currentTaskBlocked based on backend task pointer (wrong —
  // caused glitching because backend advances pointer when robot STARTS a
  // dep task, not when it FINISHES).
  useEffect(() => {
    const interval = setInterval(() => {
      if (!robotStarted) return;
      fetch("http://127.0.0.1:8000/robot/message")
        .then(res => res.json())
        .then(data => {
          if (data.executionMessage !== undefined) setRobotExecutionMessage(data.executionMessage);
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(interval);
  }, [robotStarted]);



  // Fetch execution state periodically
  const fetchExecutionState = useCallback(async () => {
    try {
      const response = await axios.get("http://127.0.0.1:8000/get-execution-state");

      console.log("🔍 Debug: Robot Assigned Tasks:", response.data.robot_assigned_tasks);
      console.log("🔍 Debug: All Finished Tasks:", response.data.all_finished_tasks);

      const allTasks = tasks;
      const allFinished = response.data.all_finished_tasks.map(t => t.trim().toLowerCase());

      const humanFinishedTasks = allTasks
        .filter(task => task.assignedTo === "Human")
        .filter(task => {
          const taskName = task.name?.trim().toLowerCase();
          const humanAssigned = response.data.human_assigned_tasks.map(t => t.trim().toLowerCase());
          return allFinished.includes(taskName) && !humanAssigned.includes(taskName);
        })
        .map(task => task.name);

      const robotFinishedTasks = allTasks
        .filter(task => task.assignedTo === "Robot")
        .filter(task => {
          const taskName = task.name?.trim().toLowerCase();
          const robotAssigned = response.data.robot_assigned_tasks.map(t => t.trim().toLowerCase());
          return allFinished.includes(taskName) && !robotAssigned.includes(taskName);
        })
        .map(task => task.name);

      console.log("🔍 Debug: Human Finished Tasks:", humanFinishedTasks);
      console.log("🔍 Debug: Robot Finished Tasks:", robotFinishedTasks);

      // Merge backend state with frontend-tracked completions.
      // We NEVER replace human_finished — that list is owned by the frontend
      // (updated immediately in nextHumanTask on each click). Replacing it
      // would wipe completedTaskNames and prevent inspection popups from firing.
      // We DO accept robot_finished from the backend (only source of truth for robot).
      // all_finished is used for dependency checks only — safe to replace.
      setFinishedTasks(prev => {
        // Merge human_finished: keep all locally tracked + add any from backend
        const prevHuman = new Set(prev.human_finished || []);
        humanFinishedTasks.forEach(n => prevHuman.add(n));

        // Robot finished: accept backend list (robot completions have no local tracking)
        const prevRobot = new Set(prev.robot_finished || []);
        robotFinishedTasks.forEach(n => prevRobot.add(n));

        return {
          human_finished: [...prevHuman],
          robot_finished: [...prevRobot],
          all_finished: response.data.all_finished_tasks,
        };
      });

      // Set assignment for robot-finished tasks so inspection whoNote is correct,
      // and trigger inspection popup for any robot task that has a trigger.
      if (robotFinishedTasks.length > 0) {
        setCompletedTaskAssignments(prev => {
          const updated = {...prev};
          robotFinishedTasks.forEach(name => { if (!updated[name]) updated[name] = "Robot"; });
          return updated;
        });
        // Record robot's own active-work time: elapsed seconds when its LAST
        // task finished so far. Only log/update for genuinely NEW completions
        // this poll — robotFinishedTasks re-lists everything finished to date.
        const newlyFinished = robotFinishedTasks.filter(name => !robotTimedTasksRef.current.has(name));
        if (newlyFinished.length > 0 && startTime) {
          const elapsedNow = Math.round((Date.now() - startTime) / 1000);
          newlyFinished.forEach(name => {
            robotTimedTasksRef.current.add(name);
            const duration = Math.max(0, elapsedNow - lastAgentFinishRef.current.Robot);
            taskActualDurationsRef.current[name] = duration;
            lastAgentFinishRef.current.Robot = elapsedNow;
            logEvent("ROBOT_TASK_COMPLETE", {
              taskName:  name,
              assignedTo: "Robot",
              scenario:  selectedScenario,
              elapsed_s: elapsedNow,
              duration_s: duration,
            });
          });
          setRobotTimeS(elapsedNow);
        }
        // Fire inspection for newly robot-finished triggerable tasks (experiment only).
        // When robot completes a screw task, ask human to CHECK the result:
        //   "Is the colour correct? Is it flush?"
        // The popup appears on the human's screen so they can verify robot's work.
        // Combined groups (e.g. both hospital screws) only fire once ALL of
        // their sub-tasks are finished — so the human gets ONE popup covering
        // both screws instead of two separate ones.
        // Only fires in A/B/C/D — inspections disabled during training.
        if (!trainingOnly) {
          const allFinishedLower = new Set(allFinished.map(x => x.trim().toLowerCase()));
          robotFinishedTasks.forEach(name => {
            const key = TASK_TO_INSPECTION_KEY[name];
            if (!key) return;
            const groupTasks = INSPECTION_GROUPS[key];
            const ready = groupTasks
              ? groupTasks.every(st => allFinishedLower.has(st.trim().toLowerCase()))
              : true;
            if (!ready) return;
            setTriggeredInspections(prev => {
              if (!prev.has(key)) {
                enqueueInspection(key);
                return new Set([...prev, key]);
              }
              return prev;
            });
          });
        }
      }

      // Detect if robot is blocked waiting for a human task
      // Current robot task deps that are not yet finished = robot is waiting
      const robotCurrentTask = response.data.current_robot_task;
      if (robotCurrentTask && robotStarted) {
        const robotDeps = (response.data.task_dependencies || {})[robotCurrentTask] || [];
        const allFinishedSet = new Set(allFinished);
        const humanTaskNamesLower = new Set(
          tasks.filter(t => t.assignedTo === "Human").map(t => t.name?.trim().toLowerCase())
        );
        const waitingOnHuman = robotDeps.find(d => {
          const dl = d.trim().toLowerCase();
          return !allFinishedSet.has(dl) && humanTaskNamesLower.has(dl);
        });
        setRobotWaitingForHuman(waitingOnHuman
          ? tasks.find(t => t.name?.trim().toLowerCase() === waitingOnHuman.trim().toLowerCase())?.name || waitingOnHuman
          : null);
        // Robot is idle waiting on a human task this poll — add the ~2s
        // polling interval to the robot's accumulated wait time.
        if (waitingOnHuman) setRobotWaitS(s => s + 2);
      } else {
        setRobotWaitingForHuman(null);
      }

      // ── TASK DISPLAY FIX ──────────────────────────────────────────────────
      // Do NOT update currentHumanTaskName here. The polling loop runs every
      // 2 seconds and was silently jumping the display to whatever task the
      // backend thought was ready — without waiting for the human to click Next.
      // currentHumanTaskName is now owned exclusively by the frontend:
      //   • Set to the first human task when Start is pressed (see startRobot)
      //   • Advanced only when the human clicks Next (see nextHumanTask)
      //   • Reset to null on scenario change or restart
      //
      // We DO update the blocked/dependency warning on every poll.
      // This checks whether the CURRENTLY DISPLAYED task has unmet deps
      // (e.g. Hospital_big_top shown but Hospital_base robot not done yet).
      // The Next button is disabled while blocked — human must wait.
      if (currentHumanTaskName) {
        const taskDeps = response.data.task_dependencies || {};
        // Case-insensitive lookup: backend key may differ in case from frontend name
        const currentNameLower = currentHumanTaskName.trim().toLowerCase();
        const depsKey = Object.keys(taskDeps).find(k => k.trim().toLowerCase() === currentNameLower);
        const deps = (depsKey ? taskDeps[depsKey] : null) || taskDeps[currentHumanTaskName] || [];

        // Only block if the unmet dep is assigned to the ROBOT.
        // If the dep is assigned to the human (e.g. T1 all-human run),
        // it will be done in sequence via Next clicks — no wait needed.
        const robotTaskNames = new Set(
          tasks.filter(t => t.assignedTo === "Robot").map(t => t.name?.trim().toLowerCase())
        );
        const allFinishedLowerSet = new Set(allFinished.map(n => n.trim().toLowerCase()));
        const unmetRobotDeps = deps.filter(d => {
          const dl = d.trim().toLowerCase();
          return !allFinishedLowerSet.has(dl) && robotTaskNames.has(dl);
        });

        if (unmetRobotDeps.length > 0) {
          // ── LIVE RE-SCAN: before locking into a blocked/waiting state,
          // check whether a DIFFERENT human task has become ready in the
          // meantime. currentHumanTaskName is only ever chosen once (on the
          // previous Next click) — if the robot clears a different task's
          // dependency sooner than the one on screen, the display used to
          // stay locked on the original, stuck task while the human sat
          // idle watching ITS specific blocker clear, even though another
          // task was fully doable the whole time. This runs every poll
          // (~2s), so a newly-ready task gets picked up almost immediately.
          // Only ever switches to a task that's genuinely ready right now —
          // never changes WHICH agent a task belongs to, and never skips
          // ahead of a task that's still itself blocked.
          const doneNamesLower = new Set(allFinished.map(n => n.trim().toLowerCase()));
          const currentLower = currentHumanTaskName.trim().toLowerCase();
          // Same seeded tiebreak as elsewhere, in case more than one other
          // task turns out to be ready at once.
          const effectiveParticipantIdRescan = participantId || participantIdProp || "UNKNOWN";
          const shuffledRescanOrder = seededShuffle(humanTasks.map(t=>t.id), `${effectiveParticipantIdRescan}|${selectedScenario}`);
          // Build a case-insensitive lookup for task_dependencies
          const taskDepsLower = {};
          for (const [k, v] of Object.entries(taskDeps)) {
            taskDepsLower[k.trim().toLowerCase()] = v;
          }
          const readyNowCandidates = humanTasks.filter(t => {
            const tNameLower = t.name?.trim().toLowerCase();
            if (!tNameLower || tNameLower === currentLower) return false;
            if (doneNamesLower.has(tNameLower)) return false;
            const tDeps = taskDepsLower[tNameLower] || taskDeps[t.name] || [];
            return tDeps.every(d => doneNamesLower.has(d.trim().toLowerCase()));
          });
          readyNowCandidates.sort((a,b) => shuffledRescanOrder.indexOf(a.id) - shuffledRescanOrder.indexOf(b.id));
          const switchCandidate = readyNowCandidates[0];

          if (switchCandidate) {
            setCurrentHumanTaskName(switchCandidate.name);
            setCurrentTaskBlocked(false);
            setBlockedTaskMessage("");
          } else {
            setCurrentTaskBlocked(true);
            setBlockedTaskMessage(
              `Waiting for robot to complete: ${unmetRobotDeps.map(d => d.replace(/_/g," ")).join(", ")}`
            );
            // Human is genuinely blocked (no other ready task exists) this
            // poll — add the ~2s polling interval to the human's
            // accumulated wait time.
            setHumanWaitS(s => s + 2);
            // While human is waiting for robot — show any pending inspection
            // that was triggered by a completed task but not yet confirmed.
            // This makes productive use of the wait time.
            if (!trainingOnly) {
              setTriggeredInspections(prev => {
                // Find a completed task that has an inspection trigger,
                // has been triggered, but not yet confirmed
                const allDone = new Set([
                  ...(finishedTasks?.all_finished || []).map(n => n.trim().toLowerCase()),
                  ...(finishedTasks?.human_finished || []).map(n => n.trim().toLowerCase()),
                ]);
                for (const name of prev) {
                  const nameLower = name.trim().toLowerCase();
                  if (allDone.has(nameLower) && !confirmedInspections.has(name)) {
                    // Show this inspection while waiting
                    enqueueInspection(name);
                    break;
                  }
                }
                return prev; // don't change set
              });
            }
          }
        } else {
          setCurrentTaskBlocked(false);
          setBlockedTaskMessage("");
        }
      } else {
        setCurrentTaskBlocked(false);
        setBlockedTaskMessage("");
      }

    } catch (error) {
      console.error("Failed to fetch execution state:", error);
    }
  }, [tasks, currentHumanTaskName]);

  // Fetch execution state on component mount and periodically
  useEffect(() => {
    // Don't start polling if all tasks are completely finished
    if (areAllTasksFinished) {
      console.log("Skipping execution state polling - all tasks finished");
      return;
    }
    
    fetchExecutionState();
    const interval = setInterval(fetchExecutionState, 2000);
    return () => clearInterval(interval);
  }, [areAllTasksFinished, fetchExecutionState]);

  useEffect(() => {
    if (areAllTasksFinished && selectedScenario && startTime) {
      // Record execution time
      const execSecs = startTime ? Math.round((Date.now() - startTime) / 1000) : null;
      // Stop live timer — freeze it at its final value rather than clearing
      // it, so the elapsed time stays visible in the top bar once finished
      // (starts ticking on Start, stops/freezes on Finish — never vanishes).
      if (timerIntervalRef.current) { clearInterval(timerIntervalRef.current); timerIntervalRef.current = null; }
      if (execSecs) {
        setLiveElapsed(execSecs); // snap the frozen display to the exact logged time
        setExecutionTime(execSecs);
        if (optimalMS !== null) setTimePenaltySec(Math.max(0, execSecs - optimalMS));
        // Save per-scenario result for efficiency display at the end
        setScenarioResults(prev => ({
          ...prev,
          [selectedScenario]: {
            executionTime: execSecs,
            optimalMS,
            prefSatisfaction,
            pvScore,
          }
        }));
      }

      // Log to master Excel (all scenarios including training — the backend
      // itself now decides to skip training runs, so no per-file writes
      // happen for T1/T2/T3, but the frontend fires the same event either way).
      const humanTasks = tasks.filter(t=>t.assignedTo==="Human"&&!t.fixedToHuman).map(t=>t.name);
      const robotTasks = tasks.filter(t=>t.assignedTo==="Robot").map(t=>t.name);
      const scenarioStartTs = startTime
        ? new Date(startTime).toTimeString().split(" ")[0]
        : "";
      const allocationConfirmedTs = allocationConfirmedAt
        ? new Date(allocationConfirmedAt).toTimeString().split(" ")[0]
        : "";
      const timeAllocToStartS = (allocationConfirmedAt && startTime)
        ? Math.round((startTime - allocationConfirmedAt) / 1000)
        : "";
      // Per-task preference data for RQ3
      const taskPreferences = tasks.map(t=>({
        task_id:         `T${t.id}`,
        task_name:       t.name,
        task_type:       t.task_type||"",
        task_complexity: t.task_complexity||"",
        complexity_label:t.complexity_label||"",
        score:           t.fixedToHuman ? "" : (taskScores[t.id]??""),
        assigned_to:     t.assignedTo,
        fixed_to_human:  !!t.fixedToHuman,
        time_human:      t.time_human??"",
        time_robot:      t.time_robot??"",
        actual_duration_s: taskActualDurationsRef.current[t.name] ?? "",
      }));
      axios.post("http://127.0.0.1:8000/log-scenario-complete", {
        participantId:    participantId || participantIdProp || "UNKNOWN",
        scenario:         selectedScenario,
        totalTime:        execSecs,
        humanTimeS,
        robotTimeS,
        humanWaitS,
        robotWaitS,
        plannedMakespan:  optimalMS,
        timeViolationPct: timeEffLoss,
        humanTasks,
        robotTasks,
        prefSatisfaction: prefSatisfaction,
        pvScore:          pvScore,
        startTime:        scenarioStartTs,
        allocationConfirmedTime: allocationConfirmedTs,
        timeAllocToStartS,
        taskPreferences,
        inspectionChecked: Object.values(inspectionResults).reduce((s,r)=>s+Object.values(r.itemStates||{}).filter(v=>v==="checked").length,0),
        inspectionFixed:   Object.values(inspectionResults).reduce((s,r)=>s+(r.fixedCount||0),0),
      }).catch(e => console.warn("log-scenario-complete failed:", e));

      // Mark ALL scenarios complete (training T1/T2/T3 and experiment A/B/C/D)
      if (selectedScenario && !completedScenarios.has(selectedScenario)) {
        markScenarioComplete(selectedScenario);
      }
    }
  }, [areAllTasksFinished, selectedScenario]);

  // When user selects a new scenario, reset all execution state
  React.useEffect(() => {
    if (selectedScenario) {
      // Delay reset by 500ms so that the log-scenario-complete POST
      // (triggered by the areAllTasksFinished+selectedScenario effect) has
      // time to capture startTime and other metrics before they are cleared.
      const t = setTimeout(() => resetForNewScenario(), 500);
      return () => clearTimeout(t);
    }
  }, [selectedScenario]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset robot + polling execution state
  useEffect(() => {

    
    // Reset all frontend state variables
    // Don't reset if all tasks (human + robot) are completely finished
    if (!areAllTasksFinished) {
      setCurrentHumanStep(0);
      setCurrentHumanTaskName(null);
      setFinished(false);
      setFinishedTasks({
        human_finished: [],
        robot_finished: [],
        all_finished: []
      });
    }
    // Reset inspection state so popups fire fresh in every scenario/training
    setPendingInspection(null);
    setInspectionQueue([]);
    setTriggeredInspections(new Set());
    setCompletedTaskAssignments({});
    setHumanTimeS(0);
    setRobotTimeS(0);
    setHumanWaitS(0);
    setRobotWaitS(0);
    robotTimedTasksRef.current = new Set();
    taskActualDurationsRef.current = {};
    lastAgentFinishRef.current = { Human: 0, Robot: 0 };
    setCurrentRobotTask(null);
    setExecutedRobotTasks([]);
    setIsRobotRunning(false);
    setRobotStarted(false);
    setRobotPaused(false);
    setRobotFinished(false);
    setRobotMessage("");
    setRobotInitialized(false);
    setCurrentTaskBlocked(false);
    setBlockedTaskMessage("");
    setStartPressed(false);
    setShowTaskPopup(false);
    setCurrentTask(null);
    setUserAnswer("");
    setApplied(false);
    setAllocationTime(null);
    setStartTime(null);
    setLiveElapsed(null);
    if (timerIntervalRef.current) { clearInterval(timerIntervalRef.current); timerIntervalRef.current = null; }
    // NOTE: participantId is intentionally NOT reset here — it must stay in
    // sync with participantIdProp (see sync effect below) so every logged
    // event is correctly attributed to the participant for this session.
    setTaskMode("");
    setTaskOrder("");
    
    // Clear any pending robot messages and blocked states immediately
    setTimeout(() => {
      setRobotMessage("");
      setCurrentTaskBlocked(false);
      setBlockedTaskMessage("");

    }, 500);
    
    // Reset robot state and dependencies
    axios.post("http://127.0.0.1:8000/robot/reset")
      .then(res => console.log("✅ Robot state reset after frontend load"))
      .catch(err => console.error("❌ Failed to reset robot state:", err));
    
    // Also reset dependencies explicitly to ensure all lists are cleared
    axios.post("http://127.0.0.1:8000/reset-dependencies")
      .then(res => console.log("✅ Dependencies reset after frontend load"))
      .catch(err => console.error("❌ Failed to reset dependencies:", err));
    
    // Reload tasks to reset their assignments
    fetch("http://localhost:8000/tasks")
      .then((res) => res.json())
      .then((data) => {
        console.log("Reloaded tasks after reset:", data);
        const updatedTasks = data.map(t => ({
          ...t,
          assignedTo: t.fixedToHuman ? "Human" : "Unassigned",
          sliderValue: t.fixedToHuman ? 8 : 4
        }));
        setTasks(updatedTasks);
        console.log("Reset tasks with initial assignments:", updatedTasks);
      })
      .catch((err) => {
        console.error("❌ Error reloading tasks after reset:", err);
      });

    // Robot state polling is now handled in the main robot message polling
    // This prevents conflicts and reduces the number of concurrent polling intervals
  }, []); // Empty dependency array - only run once on mount

  const questionTimeoutRef = useRef(null);
  const QUESTION_INTERVAL_MS = 20 * 1000; // 20 seconds

  // Play a short beep when the question popup appears
  const playBeep = useCallback(() => {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      const audioCtx = new AudioContextClass();
      const oscillator = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(880, audioCtx.currentTime); // A5
      gainNode.gain.setValueAtTime(0.0001, audioCtx.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.2, audioCtx.currentTime + 0.01);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.2); // ~200ms beep
      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 0.22);
      oscillator.onended = () => {
        try { audioCtx.close(); } catch (e) { /* noop */ }
      };
    } catch (e) {
      // Silently ignore if audio is blocked
      console.warn('Beep sound could not be played:', e);
    }
  }, []);

  const showQuestion = useCallback(() => {
    console.log("showQuestion called - showing popup");
    const randomTask = secondaryTasks[Math.floor(Math.random() * secondaryTasks.length)];
    setCurrentTask(randomTask);
    setUserAnswer("");
    // setShowTaskPopup(true);  // DISABLED — question popups removed
    // playBeep();              // DISABLED
    logEvent("Question Popup Shown", { question: randomTask.question });
  }, [logEvent, secondaryTasks, playBeep]);



  const isEditable = !robotStarted;

  const updateTaskRole = (taskId, assignedTo, sliderValue = 5) => {
    logEvent("Task Allocation Changed", { taskId, assignedTo, sliderValue });

    // If the interface is not editable, return
    if (!isEditable) return;

    // Prevent changing tasks that are fixed to Human
    const targetTask = tasks.find((task) => task.id === taskId);
    if (targetTask && targetTask.fixedToHuman) {
      console.log(`Task ${taskId} is fixed to Human and cannot be modified.`);
      return;
    }

    // Update the tasks if editable and not fixed
    const updatedTasks = tasks.map((task) =>
      task.id === taskId ? { ...task, assignedTo, sliderValue } : task
    );
    setTasks(updatedTasks);
  };


  // Participant ID is only claimed when:
  //   1. Experimenter toggles Save ON (handleSaveToggle)
  //   2. Experimenter clicks New Participant (handleNewParticipant)
  // Never auto-claimed on mount — prevents double-increment on reload.


  useEffect(() => {
    const interval = setInterval(() => {
      // Don't poll if all tasks are completely finished
      if (areAllTasksFinished) {
        return;
      }
      
      // Only poll if robot has started and not finished
      if (robotStarted && !robotFinished) {
        axios.get("http://127.0.0.1:8000/robot/execution_state")
          .then(res => {
            const newTask = res.data.current_task;
            setCurrentRobotTask(prev => {
              if (newTask !== prev && newTask) setGameVisible(true);
              return newTask;
            });
            setExecutedRobotTasks(res.data.executed_tasks);
          })
          .catch(err => console.error("Failed to fetch robot execution state", err));

        axios.get("http://127.0.0.1:8000/robot/all_completed")
          .then(res => {
            if (res.data.all_completed) {
              setRobotFinished(true) // Disable Resume button
            }
          })
          .catch(err => console.error("Failed to check robot completion", err));
      }
    }, 2000); // Increased from 500ms to 2000ms

    return () => clearInterval(interval);
  }, [robotStarted, robotFinished, areAllTasksFinished]);

  // Function to start the question timer
  const startQuestionTimer = useCallback(() => {
    console.log("startQuestionTimer called");
    if (questionTimeoutRef.current) {
      clearTimeout(questionTimeoutRef.current);
    }
    // DISABLED: question popup timer removed for experiment
    questionTimeoutRef.current = null && setTimeout(() => {
      console.log("Question timer expired - calling showQuestion");
      showQuestion();
    }, QUESTION_INTERVAL_MS); // show question every 20 minutes
  }, [showQuestion]);

  // Function to stop the question timer
  const stopQuestionTimer = useCallback(() => {
    if (questionTimeoutRef.current) {
      clearTimeout(questionTimeoutRef.current);
      questionTimeoutRef.current = null;
    }
  }, []);

  // Monitor currentHumanStep changes and check dependencies for current task
  // Dependency checking is now handled in the robot message polling
  // This prevents the blinking issue by using consistent 2-second intervals

  // Handle task reordering - ensure current step is valid
  useEffect(() => {
    // Don't run if all tasks are completely finished
    if (areAllTasksFinished) {
      return;
    }
    
    if (humanTasks.length > 0 && currentHumanStep >= humanTasks.length) {
      // If current step is beyond the available tasks, reset to the last available task
      setCurrentHumanStep(Math.max(0, humanTasks.length - 1));
    }
  }, [humanTasks, currentHumanStep, areAllTasksFinished]);

  // Monitor taskOrder changes and manage question timer
  useEffect(() => {
    console.log("Question timer useEffect - taskOrder:", taskOrder, "robotStarted:", robotStarted, "finished:", finished);
    if (taskOrder === "Question" && robotStarted && !finished) {
      // Start question timer when Question mode is enabled and robot is running
      console.log("Starting question timer");
      startQuestionTimer();
    } else {
      // Stop question timer when Question mode is disabled or robot is not running
      console.log("Stopping question timer");
      stopQuestionTimer();
    }
  }, [taskOrder, robotStarted, finished, startQuestionTimer, stopQuestionTimer]);





  const startRobot = () => {
    logEvent("SCENARIO_START", {
      scenario:  selectedScenario,
      humanTasks: tasks.filter(t=>t.assignedTo==="Human").map(t=>t.name),
      robotTasks: tasks.filter(t=>t.assignedTo==="Robot").map(t=>t.name),
      pss:       prefSatisfaction,
      pv:        pvScore,
      planned_s: optimalMS,
    });
    setRobotFinished(false); // reset flag for resume button
    setStartPressed(true);
    if (!isRobotRunning) {
      const now = Date.now();
      setStartTime(now);
      setLiveElapsed(0);
      setIsRobotRunning(true);
      setRobotStarted(true);
      // Start live timer — ticks every second
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = setInterval(() => {
        setLiveElapsed(Math.floor((Date.now() - now) / 1000));
      }, 1000);

      // Save participant task order if in yellow mode
      if (taskMode === "First: Yellow") {
        // Use currentBlockOrder if available, otherwise fall back to tasks
        const orderToSave = currentBlockOrder.length > 0 ? currentBlockOrder : tasks;
        
        // Log the exact block order being saved
        console.log("🔍 Saving block order for participant:", participantId);
        console.log("🔍 Current block order state:", currentBlockOrder.map(b => b.name));
        console.log("🔍 Block order being saved:", orderToSave.map(b => b.name || b.name));
        
        axios.post("http://127.0.0.1:8000/save-participant-order", {
          participantId: participantId,
          blockOrder: orderToSave,
          taskMode: taskMode
        })
        .then((res) => {
          console.log("✅ Participant block order saved:", res.data);
        })
        .catch((err) => {
          console.error("❌ Failed to save participant block order:", err);
        });
      }

      // Set the first human task name so the instruction panel shows immediately.
      // This is the ONLY place (besides nextHumanTask) that sets currentHumanTaskName.
      // The polling loop never touches it — display only changes on human action.
      // Find the first READY human task — dep-sorted, not section-order.
      // No-dep tasks first (Museum, Triangle, Snap_buttom etc.) so the human
      // starts immediately on independent work rather than waiting.
      const robotNamesLower = new Set(
        tasks.filter(t => t.assignedTo === "Robot").map(t => t.name?.trim().toLowerCase())
      );
      const allDepMapStart = taskDependencies?.dependencies || {};
      const humanTaskList = tasks.filter(t => t.assignedTo === "Human");

      const isReadyAtStart = (t) => {
        const deps = allDepMapStart[t.name] || [];
        // At start, nothing is finished yet — only tasks with NO dependencies are ready.
        // Tasks with deps (even human deps) are not ready until those deps are done.
        return deps.length === 0;
      };

      const readyAtStart = humanTaskList.filter(isReadyAtStart);
      // Tie-break among tasks that are ALL already at 0 deps (this list is
      // pre-filtered to isReadyAtStart) with the same seeded shuffle used by
      // the allocation/metrics math, so the order the human is actually
      // offered these independent tasks in matches what was modelled, and
      // varies participant-to-participant and across this participant's own
      // scenarios instead of always starting with the same task in TaskID order.
      const effectiveParticipantIdStart = participantId || participantIdProp || "UNKNOWN";
      const shuffledStartOrder = seededShuffle(readyAtStart.map(t=>t.id), `${effectiveParticipantIdStart}|${selectedScenario}|${now}`);
      readyAtStart.sort((a, b) => {
        const depDiff = (allDepMapStart[a.name]||[]).length - (allDepMapStart[b.name]||[]).length;
        if (depDiff !== 0) return depDiff;
        return shuffledStartOrder.indexOf(a.id) - shuffledStartOrder.indexOf(b.id);
      });
      const firstHumanTask = readyAtStart[0] || humanTaskList[0];
      if (firstHumanTask) setCurrentHumanTaskName(firstHumanTask.name);

      // Reorder the FULL task list before sending to the backend.
      //
      // Strategy: sort by dependency DEPTH first (depth = longest prerequisite
      // chain length), then shuffle within each depth level using the seeded
      // PRNG. This guarantees:
      //   1. A task never appears before its prerequisites in the queue.
      //   2. All depth-0 tasks (Hospital_base, Wheel_holder, Museum, Triangle…)
      //      are shuffled together, so Hospital_base can appear first instead
      //      of always being pushed to the end by accident.
      //   3. Each run gets a different interleaving (seed includes `now`) so
      //      the task order never feels fixed, while still respecting dep depth.
      //
      // This only reorders the array; every task's own fields (assignedTo,
      // dependencies, etc.) are untouched — it cannot change who does what.
      const allDepMapForOrder = taskDependencies?.dependencies || {};
      // Build a name→id map so we can resolve dep names to IDs
      const nameToId = Object.fromEntries(tasks.map(t => [t.name?.trim().toLowerCase(), t.id]));
      // Compute depth of each task (BFS from roots)
      const depthMap = {};
      const computeDepth = (task) => {
        const key = task.id;
        if (depthMap[key] !== undefined) return depthMap[key];
        const deps = allDepMapForOrder[task.name] || [];
        if (deps.length === 0) { depthMap[key] = 0; return 0; }
        let maxDepDepth = 0;
        for (const dName of deps) {
          const dId = nameToId[dName.trim().toLowerCase()];
          const dTask = dId ? tasks.find(t => t.id === dId) : null;
          if (dTask) {
            const d = computeDepth(dTask);
            if (d + 1 > maxDepDepth) maxDepDepth = d + 1;
          }
        }
        depthMap[key] = maxDepDepth;
        return maxDepDepth;
      };
      tasks.forEach(computeDepth);

      // Shuffle within each depth level — append `now` (captured at run start) so
      // each run is different, while dependency depth ordering is still respected.
      const shuffledTieBreak = seededShuffle(tasks.map(t=>t.id), `${effectiveParticipantIdStart}|${selectedScenario}|${now}`);
      const tasksForBackend = tasks.slice().sort((a, b) => {
        const da = depthMap[a.id] ?? 0;
        const db = depthMap[b.id] ?? 0;
        if (da !== db) return da - db; // lower depth first
        return shuffledTieBreak.indexOf(a.id) - shuffledTieBreak.indexOf(b.id); // seeded shuffle within same depth
      });

      // Start execution with current task assignments
      axios.post("http://127.0.0.1:8000/start-execution", tasksForBackend)
        .then((res) => {
          console.log("✅ Execution started:", res.data);
        })
        .catch((err) => {
          console.error("❌ Failed to start execution:", err);
        });

      // Send tasks to backend to start execution
      axios.post("http://127.0.0.1:8000/robot/start", { tasks: tasksForBackend })
        .then(() => console.log("Robot tasks queued on backend"))
        .catch((err) => console.error("Failed to start robot tasks:", err));

      // Start question timer if Question mode is active
      if (taskOrder === "Question") {
        startQuestionTimer();
      }
    }
  };

  const handleAnswerSubmit = () => {
    if (userAnswer.trim() === currentTask.answer) {
      logEvent("Question Answered", { question: currentTask.question, answer: userAnswer });
      setShowTaskPopup(false);

      // Continue showing questions if Question mode is still active
      if (taskOrder === "Question" && robotStarted) {
        startQuestionTimer();
      }
    } else {
      logEvent("Question Wrong Answer", { question: currentTask.question, answer: userAnswer });
      alert("❌ Incorrect! Try again.");
    }
  };







  const nextHumanTask = async() => {
    // currentInstruction is the task currently displayed — derived from currentHumanTaskName.
    const currentTask = currentInstruction
      ? humanTasks.find(t => t.name?.trim().toLowerCase() === currentInstruction.name?.trim().toLowerCase())
        ?? humanTasks[currentHumanStep]
      : humanTasks[currentHumanStep];

    if (!currentTask) return;

    // Check dependencies before allowing task completion
    if (currentTaskBlocked) {
      console.log("Task is blocked by dependencies, cannot proceed");
      return;
    }


    // If task has a robot followup (screwdriving), run it now before proceeding
    const followupUrp = currentTask?.robot_followup;
    if (followupUrp && followupUrp !== "None" && followupUrp !== "") {
      try {
        setRobotScrewdriving(true);
        await axios.post("http://127.0.0.1:8000/complete-human-task-with-screwdriving", {
          task_name: currentTask.name,
          followup_urp: followupUrp,
        });
        setRobotScrewdriving(false);
      } catch (error) {
        console.error("Screwdriving followup failed:", error);
        setRobotScrewdriving(false);
        try {
          await axios.post(`http://127.0.0.1:8000/complete-human-task?task_name=${currentTask.name}`);
        } catch(e) {}
      }
    } else {
      try {
        await axios.post(`http://127.0.0.1:8000/complete-human-task?task_name=${currentTask.name}`);
      } catch (error) {
        console.error("Failed to complete human task:", error);
      }
    }

    // Clear blocked state
    setCurrentTaskBlocked(false);
    setBlockedTaskMessage("");

    // Track completed human tasks for inspection popup trigger.
    // HumanInstruction watches completedTaskNames + completedTaskAssignments
    // to know when a screw task finishes and show the inspection popup.
    // Must update BEFORE logEvent so the popup fires on this render cycle.
    const taskName = currentTask.name;
    setCompletedTaskAssignments(prev => ({ ...prev, [taskName]: "Human" }));

    // Trigger inspection popup immediately if this task has a trigger.
    // Done HERE in App.js so it fires regardless of isBlocked state in HumanInstruction.
    // Inspections only fire in real experiment scenarios (A/B/C/D), not training.
    // Wheel_screw is intentionally excluded — it's always done by the human
    // (fixed task), so there's nothing independent to verify.
    // Combined screw groups (Hospital_screws, Wheel_holder_screws) are handled
    // entirely in the robot-finished-tasks block above — they only fire once
    // the robot has completed its part of that group, covering both screws
    // in ONE popup instead of one per screw.
    const HUMAN_PATH_EXCLUDED = new Set(["Wheel_screw"]);
    if (!trainingOnly && !HUMAN_PATH_EXCLUDED.has(taskName)) {
      const key = TASK_TO_INSPECTION_KEY[taskName];
      if (key && !INSPECTION_GROUPS[key]) {
        setTriggeredInspections(prev => new Set([...prev, key]));
        enqueueInspection(key);
      }
    }

    setFinishedTasks(prev => ({
      ...prev,
      human_finished: [...(prev.human_finished || []), taskName],
      all_finished:   [...(prev.all_finished   || []), taskName],
    }));

    logEvent("HUMAN_TASK_COMPLETE", {
      taskId:    `T${currentTask.id}`,
      taskName:  currentTask.name,
      assignedTo: "Human",
      score:     taskScores[currentTask.id] ?? "",
      scenario:  selectedScenario,
      elapsed_s: startTime ? Math.round((Date.now()-startTime)/1000) : "",
      duration_s: startTime ? Math.max(0, Math.round((Date.now()-startTime)/1000) - lastAgentFinishRef.current.Human) : "",
    });
    // Human's own active-work time = elapsed time when their LAST task finished.
    if (startTime) {
      const elapsedNow = Math.round((Date.now()-startTime)/1000);
      taskActualDurationsRef.current[currentTask.name] = Math.max(0, elapsedNow - lastAgentFinishRef.current.Human);
      lastAgentFinishRef.current.Human = elapsedNow;
      setHumanTimeS(elapsedNow);
    }

    // ── TASK DISPLAY FIX ────────────────────────────────────────────────────
    // Advance currentHumanTaskName purely in the frontend — never wait for
    // the backend to tell us what comes next. This is the ONLY place that
    // advances the displayed task; the polling loop must NOT touch it.
    //
    // Find the next human task that:
    //   1. Is not the current task
    //   2. Is not already finished (in all_finished_tasks)
    // We use the frontend task list order, which matches the allocation order.
    const doneNamesLower = new Set([
      ...(finishedTasks?.all_finished || []).map(n => n.trim().toLowerCase()),
      currentTask.name.trim().toLowerCase(),   // include current (just completed)
    ]);
    const remaining = humanTasks.filter(
      t => !doneNamesLower.has(t.name?.trim().toLowerCase())
    );

    if (remaining.length > 0) {
      // Pick the BEST ready task based on dependency graph, not section order.
      const robotTaskNamesLower = new Set(
        tasks.filter(t => t.assignedTo === "Robot").map(t => t.name?.trim().toLowerCase())
      );
      const allDepMap = taskDependencies?.dependencies || {};

      // A task is "ready now" if all its deps are either:
      //   - already finished, OR
      //   - assigned to human (human will do them in sequence, no robot wait needed)
      // Note: if a dep is assigned to robot and NOT yet finished, the task is blocked.
      const isReadyNow = (t) => {
        const deps = allDepMap[t.name] || [];
        return deps.every(d => {
          const dl = d.trim().toLowerCase();
          // Dep is satisfied only if it is ALREADY FINISHED.
          // A human-assigned dep that is not yet done is NOT satisfied —
          // the human must complete it first (via Next clicks) before this task appears.
          // A robot-assigned dep that is not finished blocks this task too (handled by blocked state).
          return doneNamesLower.has(dl);
        });
      };

      // Sort ready tasks: no-dep tasks first (can start immediately),
      // then tasks whose deps are all done. Within each group, preserve
      // topological order (tasks that unlock more things come first).
      const readyTasks = remaining.filter(isReadyNow);
      const blockedTasks = remaining.filter(t => !isReadyNow(t));

      // Sort ready tasks: prioritise whichever one actually unblocks the
      // ROBOT next (i.e. is a direct dependency of a robot task that hasn't
      // started yet) — otherwise the human can end up doing some task that
      // doesn't matter to the robot's progress while the robot sits idle
      // waiting on a DIFFERENT ready-but-not-yet-picked task. Among tasks
      // that are equally (ir)relevant to the robot, keep the existing
      // "fewer own deps first" tiebreak.
      const dependentsOf = {};
      for (const [taskName, deps] of Object.entries(allDepMap)) {
        for (const d of deps) {
          const dLower = d.trim().toLowerCase();
          if (!dependentsOf[dLower]) dependentsOf[dLower] = [];
          dependentsOf[dLower].push(taskName.trim().toLowerCase());
        }
      }
      const robotPendingLower = new Set(
        [...robotTaskNamesLower].filter(n => !doneNamesLower.has(n))
      );
      const unblocksRobot = (t) => {
        const tNameLower = t.name.trim().toLowerCase();
        const visited = new Set();
        const check = (nameLower) => {
          if (visited.has(nameLower)) return false;
          visited.add(nameLower);
          for (const dep of (dependentsOf[nameLower] || [])) {
            if (robotPendingLower.has(dep)) return true;
            if (check(dep)) return true;
          }
          return false;
        };
        return check(tNameLower);
      };

      // Final tiebreak, only reached when two ready tasks are equally
      // relevant to the robot AND have the same number of own deps: the same
      // seeded per-participant+scenario shuffle used everywhere else, so
      // genuinely-arbitrary choices vary by participant instead of always
      // falling back to fixed TaskID order.
      const effectiveParticipantIdNext = participantId || participantIdProp || "UNKNOWN";
      const shuffledTieOrder = seededShuffle(humanTasks.map(t=>t.id), `${effectiveParticipantIdNext}|${selectedScenario}`);
      readyTasks.sort((a, b) => {
        const aCritical = unblocksRobot(a) ? 0 : 1;
        const bCritical = unblocksRobot(b) ? 0 : 1;
        if (aCritical !== bCritical) return aCritical - bCritical; // robot-unblocking first
        const aDeps = (allDepMap[a.name] || []).length;
        const bDeps = (allDepMap[b.name] || []).length;
        if (aDeps !== bDeps) return aDeps - bDeps; // then: fewer own deps first
        return shuffledTieOrder.indexOf(a.id) - shuffledTieOrder.indexOf(b.id); // then: seeded shuffle
      });
      blockedTasks.sort((a, b) => shuffledTieOrder.indexOf(a.id) - shuffledTieOrder.indexOf(b.id));

      const nextTask = readyTasks.length > 0 ? readyTasks[0] : blockedTasks[0];

      // Show the ready task; if none is ready yet, show first blocked (blocked state handles display)
      setCurrentHumanTaskName((nextTask || remaining[0]).name);
    } else {
      // All human tasks done — mark finished.
      //
      // NOTE: this task's real duration and lastAgentFinishRef.current.Human
      // were ALREADY correctly recorded a few lines above (right after the
      // "HUMAN_TASK_COMPLETE" logEvent call, before we knew whether this was
      // the last task). This branch used to redundantly recompute
      // taskActualDurationsRef.current[currentTask.name] a second time here —
      // but by this point lastAgentFinishRef.current.Human had already been
      // advanced to the same elapsedNow above, so
      // elapsedNow - lastAgentFinishRef.current.Human always evaluated to 0,
      // silently overwriting the correct duration with 0. Since this branch
      // only runs for the human's LAST task — which in this study is always
      // the fixed "Inspection" task — every participant's logged
      // Actual_Duration_s for Inspection was being zeroed out, even though
      // the correct value had already been captured. Do not touch
      // taskActualDurationsRef or lastAgentFinishRef here again — just mark
      // the run as finished.
      setFinished(true);
      stopQuestionTimer();
      setCurrentHumanStep(humanTasks.length - 1);
    }
  };

  const prevHumanTask = () => {
    if (!currentInstruction) return;
    logEvent("Previous Button Pressed", { taskId: `Task_${currentInstruction.id}` });
    setCurrentTaskBlocked(false);
    setBlockedTaskMessage("");
    // Find the task before the current one in humanTasks order
    const idx = humanTasks.findIndex(
      t => t.name?.trim().toLowerCase() === currentInstruction.name?.trim().toLowerCase()
    );
    if (idx > 0) {
      setCurrentHumanTaskName(humanTasks[idx - 1].name);
    }
  };





  // Set initial value of taskOrder from localStorage
  useEffect(() => {
    const last = localStorage.getItem("lastTaskOrder");
    if (last === "Question" || last === "Free") {
      setTaskOrder(last);
    } else {
      setTaskOrder("");
    }
  }, []);

  // On restart, set taskOrder to last value
  const restartTasks = () => {
    setCurrentHumanStep(0);
    setCurrentHumanTaskName(null);
    setFinished(false);
    setIsRobotRunning(false);
    setRobotStarted(false);
    setRobotInitialized(false);
    setCurrentTaskBlocked(false);
    setBlockedTaskMessage("");
    const last = localStorage.getItem("lastTaskOrder");
    if (last === "Question" || last === "Free") {
      setTaskOrder(last);
    } else {
      setTaskOrder("");
    }
  };

  const setRobotMode = (mode) => {
    axios.post("http://127.0.0.1:8000/robot/set_mode", { mode })
      .then(res => console.log(`✅ Robot mode set to: ${mode}`))
      .catch(err => console.error("❌ Failed to set robot mode", err));
  };


  const handleApplyToggles = async () => {
    const scenarioDef = SCENARIOS.find(s => s.id === selectedScenario);
    const effectiveTaskMode  = scenarioDef ? scenarioDef.taskMode  : taskMode;
    const effectiveTaskOrder = scenarioDef ? scenarioDef.taskOrder : taskOrder;
    if (scenarioDef) {
      setTaskMode(effectiveTaskMode);
      setTaskOrder(effectiveTaskOrder);
      localStorage.setItem("lastTaskOrder", effectiveTaskOrder);
    }
    setAllocationConfirmed(false);
    setAllocationConfirmedAt(null);
    {
      // Cache the true optimal (Scenario A) makespan once per participant —
      // needed BOTH for B/C's efficiency-floor ceiling calculation and for
      // the "Time vs Optimal" metric reference on every scenario.
      const effectiveParticipantId = participantId || participantIdProp || "UNKNOWN";
      let allocatedTasks;
      if (selectedScenario === "A") {
        // A computes its own optimal fresh regardless — reuse that result to
        // derive the cache via one cheap simulate() pass instead of paying
        // for a second brute force just to populate the cache.
        allocatedTasks = computeAllocation(tasks, taskScores, selectedScenario, taskDependencies, trueOptimalMsRef.current, effectiveParticipantId);
        if (trueOptimalMsRef.current === null) {
          const depsA  = buildDeps(allocatedTasks, taskDependencies);
          const orderA = topoSort(allocatedTasks, depsA); // deterministic — see computeAllocation
          const id2tA  = Object.fromEntries(allocatedTasks.map(t=>[t.id,t]));
          const allocMapA = Object.fromEntries(allocatedTasks.map(t=>[t.id,t.assignedTo]));
          trueOptimalMsRef.current = simulate(allocMapA, orderA, depsA, id2tA);
        }
      } else {
        if (trueOptimalMsRef.current === null) {
          trueOptimalMsRef.current = computeTrueOptimalMakespan(tasks, taskDependencies, effectiveParticipantId);
        }
        allocatedTasks = computeAllocation(tasks, taskScores, selectedScenario, taskDependencies, trueOptimalMsRef.current, effectiveParticipantId);
      }
      setTasks(allocatedTasks);
      setAllocationConfirmed(true);
      // Preference Satisfaction Score:
      // For each flexible task assigned to Human, add its preference score.
      // Then divide by the maximum possible (sum of all scores 0+1+...+10 = 55
      // scaled to the number of flexible tasks).
      // This gives a 0–100% measure of how well the allocation respects preferences.
      // PSS (Preference Satisfaction Score): what % of total preference
      // score ended up with the human operator.
      // Scores are 0–8. PSS=100% means human got all their preferred tasks.
      const flexibleTasks = allocatedTasks.filter(t => !t.fixedToHuman);
      const humanFlexTasks = allocatedTasks.filter(t => !t.fixedToHuman && t.assignedTo === "Human");
      const scoreSum    = humanFlexTasks.reduce((sum, t) => sum + (Number(taskScores[t.id]) || 4), 0);
      const maxPossible = flexibleTasks.reduce((sum, t)  => sum + (Number(taskScores[t.id]) || 4), 0);
      const pss = maxPossible > 0 ? Math.round((scoreSum / maxPossible) * 100) : 0;
      setPrefSatisfaction(pss);
      // Compute PV and time efficiency loss for B/C/A
      const metrics = computeMetrics(allocatedTasks, taskScores, selectedScenario, taskDependencies, trueOptimalMsRef.current, effectiveParticipantId);
      setPvScore(metrics.pv ?? null);
      setOptimalMS(metrics.msMin ?? null);
      setTimeEffLoss(metrics.timeViolationPct ?? null);
      // Store all-human baseline so scenarioResults can reference it
      if(metrics.msAllHuman) setMsAllHumanBaseline(metrics.msAllHuman);
      // timePenaltySec (actual) will be set when execution finishes
    }
    setRobotMode(effectiveTaskMode === "Second: Orange" ? "orange" : "yellow");
    setApplied(true);
    setTimeout(() => { handleInitializeRobot(); }, 500);
  };


  // Thank-you page is handled by AppRouter (page 6)

  return (
    <div className="container">



      <div className="main-panel">
        <div className="left-panel">
          <div className="top-left-panel">
            <TopBar
              participantId={participantIdProp || participantId}
              awarenessScore={awarenessScore}
              saveEnabled={saveEnabled}
              handleSaveToggle={handleSaveToggle}
              testingMode={testingMode}
              handleTestingToggle={handleTestingToggle}
              liveElapsedLabel={liveElapsed !== null ? `${String(Math.floor(liveElapsed/60)).padStart(2,'0')}:${String(liveElapsed%60).padStart(2,'0')}` : null}
              onNewParticipant={null}
              onNextRun={() => {
                // Full reset then clear scenario selection so dropdown is re-enabled
                setApplied(false);
                setStartPressed(false);
                setRobotStarted(false);
                setRobotPaused(false);
                setRobotFinished(false);
                setRobotInitialized(false);
                setRobotMessage("");
                setCurrentHumanStep(0);
                setCurrentHumanTaskName(null);
                setFinished(false);
                setFinishedTasks({ human_finished: [], robot_finished: [], all_finished: [] });
                setPendingInspection(null);
                setInspectionQueue([]);
                setTriggeredInspections(new Set());
                setCompletedTaskAssignments({});
                setHumanTimeS(0);
                setRobotTimeS(0);
                setHumanWaitS(0);
                setRobotWaitS(0);
                robotTimedTasksRef.current = new Set();
                taskActualDurationsRef.current = {};
                lastAgentFinishRef.current = { Human: 0, Robot: 0 };
                setCurrentRobotTask(null);
                setExecutedRobotTasks([]);
                setIsRobotRunning(false);
                setCurrentTaskBlocked(false);
                setAllocationConfirmed(false);
    setAllocationConfirmedAt(null);
                setAllocationTime(null);
                setStartTime(null);
                setLiveElapsed(null);
                setExecutionTime(null);
                setPrefSatisfaction(null);
                setPvScore(null);
                setOptimalMS(null);
                setTimeEffLoss(null);
                if (timerIntervalRef.current) { clearInterval(timerIntervalRef.current); timerIntervalRef.current = null; }
                axios.post("http://127.0.0.1:8000/reset-dependencies").catch(()=>{});
                fetch("http://localhost:8000/tasks")
                  .then(r => r.json())
                  .then(data => setTasks(data.map(t => ({
                    ...t, assignedTo: t.fixedToHuman ? "Human" : "Unassigned", sliderValue: t.fixedToHuman ? 8 : 4
                  })))).catch(()=>{});
                // Clear selection AFTER reset so dropdown is enabled
                setSelectedScenario("");
              }}
              selectedScenario={selectedScenario}
              trainingOnly={trainingOnly}
              scenarioOrderLabel={!trainingOnly&&scenarioOrder&&scenarioOrder.length>0?scenarioOrder.map((sc,i)=>`${i+1}.${sc}`).join("  "):null}
              setSelectedScenario={setSelectedScenario}
              completedScenarios={completedScenarios}
              applied={applied}
              handleApplyToggles={handleApplyToggles}
              allTasksAssigned={allTasksAssigned}
              allocationConfirmed={allocationConfirmed}
              onConfirmAllocation={() => { setAllocationConfirmed(true); setAllocationConfirmedAt(Date.now()); }}
              startRobot={startRobot}
              startPressed={startPressed}
              robotInitialized={robotInitialized}
              onFinishAll={() => {
                if (trainingOnly && onTrainingComplete) { onTrainingComplete(selectedScenario); return; }
                if (onAllScenariosComplete) { onAllScenariosComplete(); return; }
                setShowThankYou(true);
              }}
              scenarioResults={scenarioResults}
            />

            {/* ── Metrics bar: only shown after the scenario finishes ── */}
            {executionTime !== null && (
              <div style={{display:"flex",gap:0,borderTop:"1px solid #dde3f0",flexShrink:0,background:"#f8f9ff"}}>

                {/* ── 1. Preference satisfaction — experiment only ── */}
                {!trainingOnly && prefSatisfaction !== null && (
                  <div style={{flex:1,padding:"0.4vw 0.7vw",borderRight:"1px solid #dde3f0"}}
                    title="% of your preference weight kept for you rather than the robot.">
                    <div style={{fontSize:"0.58vw",color:"#888",marginBottom:"0.15vw"}}>
                      Preference kept
                    </div>
                    <div style={{display:"flex",alignItems:"center",gap:"0.35vw"}}>
                      <span style={{fontSize:"0.85vw",fontWeight:700,
                        color:prefSatisfaction>=70?"#27500A":prefSatisfaction>=40?"#633806":"#791F1F"}}>
                        {prefSatisfaction}%
                      </span>
                      <div style={{flex:1,height:"0.4vw",background:"#eaecf8",borderRadius:"1vw",overflow:"hidden"}}>
                        <div style={{width:`${prefSatisfaction}%`,height:"100%",borderRadius:"1vw",
                          background:prefSatisfaction>=70?"#4caf50":prefSatisfaction>=40?"#ef6c00":"#e53935",
                          transition:"width 0.6s ease"}}/>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── 2. Preference violation — experiment only ── */}
                {!trainingOnly && pvScore !== null && (
                  <div style={{flex:1,padding:"0.4vw 0.7vw",borderRight:"1px solid #dde3f0"}}
                    title="Avg preference score (0-10) of tasks given to the robot. Lower is better.">
                    <div style={{fontSize:"0.58vw",color:"#888",marginBottom:"0.15vw"}}>
                      Robot task score
                    </div>
                    <div style={{display:"flex",alignItems:"center",gap:"0.35vw"}}>
                      <span style={{fontSize:"0.85vw",fontWeight:700,
                        color:pvScore<=25?"#27500A":pvScore<=50?"#633806":"#791F1F"}}>
                        {(pvScore/10).toFixed(1)}/10
                      </span>
                      <div style={{flex:1,height:"0.4vw",background:"#eaecf8",borderRadius:"1vw",overflow:"hidden"}}>
                        <div style={{width:`${pvScore}%`,height:"100%",borderRadius:"1vw",
                          background:pvScore<=25?"#4caf50":pvScore<=50?"#ef6c00":"#e53935",
                          transition:"width 0.6s ease"}}/>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── 3. Time vs optimal — experiment only ── */}
                {!trainingOnly && optimalMS !== null && (
                  <div style={{flex:1,padding:"0.4vw 0.7vw",borderRight:"1px solid #dde3f0"}}
                    title={`Fastest possible (Scenario A): ${optimalMS}s.`}>
                    <div style={{fontSize:"0.58vw",color:"#888",marginBottom:"0.15vw"}}>
                      Time vs optimal
                    </div>
                    {timeEffLoss !== null && timeEffLoss > 0 ? (
                      <span style={{fontSize:"0.78vw",fontWeight:700,
                        color:timeEffLoss<=5?"#27500A":timeEffLoss<=15?"#633806":"#791F1F"}}>
                        +{timeEffLoss}%
                      </span>
                    ) : (
                      <span style={{fontSize:"0.78vw",fontWeight:700,color:"#27500A"}}>optimal</span>
                    )}
                    {timePenaltySec !== null && (
                      <div style={{fontSize:"0.55vw",color:timePenaltySec<=10?"#27500A":timePenaltySec<=60?"#633806":"#791F1F"}}>
                        +{timePenaltySec}s actual
                      </div>
                    )}
                  </div>
                )}

                {/* ── 4. Execution time ── */}
                <div style={{flex:1,padding:"0.4vw 0.7vw"}}>
                  <div style={{fontSize:"0.58vw",color:"#888",marginBottom:"0.15vw"}}>Time</div>
                  <div style={{fontSize:"0.85vw",fontWeight:800,color:"#1D9E75"}}>
                    ✓ {Math.floor(executionTime/60)}m {String(executionTime%60).padStart(2,'0')}s
                  </div>
                  {awarenessScore > 0 && (
                    <div style={{fontSize:"0.55vw",color:"#3C3489",marginTop:"0.1vw"}}>
                      ⭐ {awarenessScore}
                    </div>
                  )}
                </div>

              </div>
            )}
          </div>

          <div className="bottom-panel" style={{position:"relative",flexDirection:"column",padding:0,overflow:"hidden"}}>

              {/* App-level inspection overlay — renders above everything including blocked state */}
              {pendingInspection && (
                <div style={{
                  position:"absolute", inset:0, zIndex:200,
                  background:"rgba(0,0,0,0.55)",
                  display:"flex", alignItems:"center", justifyContent:"center",
                  padding:"1vw",
                }}>
                  <div style={{width:"min(520px,90%)", maxHeight:"80vh", overflowY:"auto"}}>
                    <InspectionPrompt
                      triggerName={pendingInspection}
                      assignedTo={completedTaskAssignments[pendingInspection] || "Human"}
                      subAssignments={completedTaskAssignments}
                      onConfirm={(taskName, result) => {
                        // Confirm current, then show next in queue if any
                        setInspectionQueue(q => {
                          const [next, ...rest] = q;
                          setPendingInspection(next ?? null);
                          return rest;
                        });
                        setConfirmedInspections(prev => new Set([...prev, taskName]));
                        setInspectionResults(prev => ({...prev, [taskName]: result}));
                        if (participantId) {
                          axios.post("http://127.0.0.1:8000/log-event", {
                            participantId,
                            scenario: selectedScenario,
                            event: "INSPECTION_CONFIRMED",
                            details: {
                              taskName,
                              fixedCount: result?.fixedCount || 0,
                              itemStates: result?.itemStates || {},
                            }
                          }).catch(() => {});
                        }
                      }}
                    />
                  </div>
                </div>
              )}

              <div style={{flex:1,minHeight:0,display:"flex",overflow:"hidden"}}>
                <div className="instruction-content">
                  <HumanInstruction
                    instruction={
                      robotScrewdriving
                        ? "🔩 Robot is tightening the screw — please wait..."
                        : robotStarted
                          ? (currentInstruction?.description_human || currentInstruction?.description)
                          : "Here i show you the instruction for each step"
                    }
                    image={robotStarted ? currentInstruction?.image : "/final.png"}
                    image2={robotStarted ? currentInstruction?.image2 : null}
                    nextStep={nextHumanTask}
                    prevStep={prevHumanTask}
                    finished={finished}
                    restart={restartTasks}
                    isLast={isLast}
                    currentTask={currentInstruction}
                    currentStep={currentHumanStep}
                    totalTasks={humanTasks.length}
                    isBlocked={currentTaskBlocked || robotScrewdriving}
                    blockedMessage={blockedTaskMessage}
                    robotInitialized={robotInitialized}
                    startPressed={startPressed}
                    completedTaskNames={[
                      ...(finishedTasks.human_finished||[]),
                      ...(finishedTasks.robot_finished||[])
                    ]}
                    completedTaskAssignments={completedTaskAssignments}
                    hasPendingInspection={!!pendingInspection}
                    onInspectionConfirmed={(taskName, result) => {
                      // Log inspection result to backend
                      if (participantId) {
                        axios.post("http://127.0.0.1:8000/log-event", {
                          participantId,
                          scenario: selectedScenario,
                          event: "INSPECTION_CONFIRMED",
                          details: {
                            taskName,
                            fixedCount: result?.fixedCount || 0,
                            itemStates: result?.itemStates || {},
                          }
                        }).catch(()=>{});
                      }
                    }}
                  />
                </div>
                <div className="robot-communicator-column">
                  <RobotCommunicator message={robotMessage} robotExecutionMessage={robotExecutionMessage} robotWaitingForHuman={robotWaitingForHuman} />
                  <div className="robot-controls">
                    <div
                      className={`toggle-option ${robotPaused ? "" : "active"} ${areAllTasksFinished || !robotStarted ? "disabled" : ""}`}
                      onClick={() => { if (!areAllTasksFinished && robotStarted) handleResume(); }}
                    >
                      ▶ Resume
                    </div>
                    <div
                      className={`toggle-option ${robotPaused ? "active" : ""}`}
                      onClick={() => handlePause()}
                    >
                      ⏸ Pause
                    </div>
                    <div
                      className={`toggle-option ${isInitializingRobot ? "initializing" : ""}`}
                      onClick={() => handleInitializeRobot()}
                    >
                      {isInitializingRobot ? "⏳ Initializing…" : "⚙ Initialize"}
                    </div>
                  </div>
                </div>
              </div>
          </div>
        </div>

        <div className="right-panel">
          <TaskSequenceView
            tasks={tasks}
            setTasks={(newOrder)=>{ if(Array.isArray(newOrder)) setTasks(newOrder); }}
            updateTaskRole={updateTaskRole}
            editable={false}
            robotStarted={robotStarted}
            onOrderChange={handleTaskOrderChange}
            savedBlockOrder={savedBlockOrder}
            taskScores={trainingOnly ? {} : taskScores}
            selectedScenario={selectedScenario}
          />
            

        </div>
        {false && showTaskPopup && currentTask && ( // DISABLED
          <>
            <div className="question-popup-overlay"></div>
            <div className="question-popup">
              <h3>{currentTask.question}</h3>
              <input
                type="text"
                value={userAnswer}
                onChange={(e) => setUserAnswer(e.target.value)}
                placeholder="Your answer"
              />
              <button onClick={handleAnswerSubmit}>Submit</button>
            </div>
          </>
        )}



      </div>
    </div>
  );

}

export default App;
