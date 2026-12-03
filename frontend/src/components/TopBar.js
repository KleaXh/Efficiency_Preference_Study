import React from "react";

// ── Training runs (not counted in 0/4 progress) ──────────────────
const TRAININGS = [
  { id:"T1", label:"Training 1 — Human only",   description:"You perform all tasks yourself. This run measures your individual task times — used later to personalise the allocation." },
  { id:"T2", label:"Training 2 — Robot only",   description:"The robot performs all flexible tasks. Observe how the robot works and familiarise yourself with the assembly." },
  { id:"T3", label:"Training 3 — Collaboration",description:"A pre-defined split: you and the robot share the tasks. Learn how collaboration works in practice before the real experiment." },
];

// ── Experiment scenarios (counted in 0/4 progress) ───────────────
const SCENARIOS = [
  { id:"A", label:"Scenario A", taskMode:"First: Yellow",  taskOrder:"Free"     },
  { id:"B", label:"Scenario B", taskMode:"First: Yellow",  taskOrder:"Question" },
  { id:"C", label:"Scenario C", taskMode:"Second: Orange", taskOrder:"Free"     },
  { id:"D", label:"Scenario D", taskMode:"Second: Orange", taskOrder:"Question" },
];

const T={accent:"#5a7ef5",accent2:"#43c6ac",text:"#1a1a2e",muted:"#555",border:"#dde3f0",green:"#4caf50",red:"#c00"};

function TopBar({participantId,saveEnabled,handleSaveToggle,testingMode=false,handleTestingToggle,scenarioStartTime=null,onNewParticipant,selectedScenario,setSelectedScenario,onNextRun,completedScenarios,applied,handleApplyToggles,allTasksAssigned,allocationConfirmed,onConfirmAllocation,startRobot,startPressed,robotInitialized,onFinishAll,awarenessScore,scenarioResults={},scenarioOrderLabel=null,trainingOnly=false}) {
  const done = completedScenarios||new Set();
  const doneCount = trainingOnly
    ? [...done].filter(s=>["T1","T2","T3"].includes(s)).length
    : [...done].filter(s=>["A","B","C","D"].includes(s)).length;
  const doneTotal = trainingOnly ? 3 : 4;
  const allDone   = doneCount === doneTotal;

  const applyDisabled=!selectedScenario||applied;
  const canStart=applied&&allocationConfirmed&&allTasksAssigned&&robotInitialized;

  return(
    <div style={{background:"white",borderBottom:`1px solid ${T.border}`,padding:"0.6vw 1vw",display:"flex",flexDirection:"column",gap:"0.45vw",fontFamily:"-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif",fontSize:"0.8vw"}}>
      <div style={{display:"flex",alignItems:"center",gap:"0.8vw"}}>
        {/* ID + Order — shown in training and experiment */}
        {participantId && (
          <div style={{display:"flex",alignItems:"center",gap:"0.3vw",
            background:"#0C447C",borderRadius:"0.4vw",padding:"0.15vw 0.6vw"}}>
            <span style={{fontSize:"0.58vw",color:"rgba(255,255,255,0.7)"}}>ID</span>
            <span style={{fontSize:"0.7vw",fontWeight:700,color:"white"}}>{participantId||"—"}</span>
            {scenarioOrderLabel&&(
              <>
                <span style={{width:1,height:"1vw",background:"rgba(255,255,255,0.3)",margin:"0 0.15vw"}}/>
                {scenarioOrderLabel.split("  ").map((item,i)=>{
                  const parts=item.split(".");
                  const sc=parts[1];
                  const isDone=completedScenarios&&completedScenarios.has&&completedScenarios.has(sc);
                  const isCur=selectedScenario===sc&&applied;
                  return(
                    <span key={i} style={{
                      fontSize:"0.6vw",fontWeight:700,padding:"0.06vw 0.3vw",borderRadius:"0.2vw",
                      background:isCur?"white":isDone?"rgba(255,255,255,0.2)":"rgba(255,255,255,0.08)",
                      color:isCur?"#0C447C":isDone?"rgba(255,255,255,0.45)":"rgba(255,255,255,0.9)",
                      textDecoration:isDone?"line-through":"none",
                    }}>{parts[0]}·{sc}</span>
                  );
                })}
              </>
            )}
          </div>
        )}
        <span style={{fontWeight:800,fontSize:"1vw",color:T.text}}>
          {trainingOnly?"Step 2 — Training":"Step 4 — Task Allocation"}
        </span>
        <span style={{color:T.muted,fontSize:"0.72vw"}}>
          {trainingOnly?"Run the three training scenarios":"Assign tasks to Human or Robot for each scenario"}
        </span>
        <div style={{marginLeft:"auto",display:"flex",alignItems:"center",gap:"0.6vw"}}>
          <label style={{fontWeight:600,color:T.text}}>Save:</label>
          <label className="switch"><input type="checkbox" checked={saveEnabled} onChange={handleSaveToggle}/><span className="slider round"/></label>
          <label style={{fontWeight:600,color:T.text,marginLeft:"0.4vw"}}>Testing:</label>
          <label className="switch"><input type="checkbox" checked={testingMode} onChange={handleTestingToggle}/><span className="slider round"/></label>
          {scenarioStartTime&&<span style={{fontSize:"0.62vw",fontWeight:600,color:T.muted,background:"#F0F3FA",padding:"0.1vw 0.45vw",borderRadius:"2vw",border:"1px solid #dde3f0"}}>🕐 Started {scenarioStartTime}</span>}
          {testingMode&&<span style={{fontSize:"0.62vw",fontWeight:700,color:"#8a5a00",background:"#FFF3D6",padding:"0.08vw 0.4vw",borderRadius:"2vw",border:"1px solid #E8C468"}}>🧪 skip enabled</span>}
          {awarenessScore>0&&<span style={{fontSize:"0.7vw",fontWeight:500,color:"#3C3489",background:"#EEEDFE",padding:"0.1vw 0.45vw",borderRadius:"2vw"}}>⭐ {awarenessScore} pts</span>}
          {onNewParticipant&&<button onClick={onNewParticipant} style={{padding:"0.28vw 0.65vw",fontSize:"0.68vw",fontWeight:600,background:"#fff3e0",color:"#e65100",border:"1px solid #ffcc80",borderRadius:"2vw",cursor:"pointer"}}>🔄 New Participant</button>}
        </div>
      </div>
      <div style={{display:"flex",alignItems:"center",gap:"1vw",flexWrap:"nowrap"}}>
        <div style={{display:"flex",alignItems:"center",gap:"0.4vw",flexShrink:0}}>
          <strong style={{color:T.text}}>Scenario:</strong>
          <select value={selectedScenario} onChange={e=>setSelectedScenario(e.target.value)} disabled={applied}
            style={{padding:"0.3vw 0.5vw",fontSize:"0.78vw",borderRadius:"0.35vw",border:`1px solid ${T.border}`,background:applied?"#f0f0f0":"white",color:T.text,cursor:applied?"not-allowed":"pointer",fontWeight:600,minWidth:"13vw"}}>
            <option value="">— choose —</option>
            {trainingOnly
              ? TRAININGS.map(t=><option key={t.id} value={t.id}>{t.label}</option>)
              : SCENARIOS.map(sc=><option key={sc.id} value={sc.id} disabled={done.has(sc.id)}>{sc.label}{done.has(sc.id)?" ✓":""}</option>)
            }
          </select>
        </div>
        <div style={{display:"flex",alignItems:"center",gap:"0.3vw"}}>
          {["T1","T2","T3"].includes(selectedScenario)&&applied&&(
            <span style={{fontSize:"0.7vw",color:T.accent,fontWeight:600,background:"#e8f0fe",padding:"0.1vw 0.5vw",borderRadius:"2vw",border:`1px solid ${T.border}`}}>
              🎓 Training mode
            </span>
          )}
          {!trainingOnly&&SCENARIOS.map(sc=>{const isDone=done.has(sc.id),isCur=selectedScenario===sc.id&&applied;return(
            <div key={sc.id} style={{width:"1.6vw",height:"1.6vw",borderRadius:"50%",display:"flex",alignItems:"center",justifyContent:"center",fontSize:"0.62vw",fontWeight:800,border:isCur?`2px solid ${T.accent}`:`1px solid ${T.border}`,background:isDone?"#b0bec5":isCur?"#e8eeff":"white",color:isDone?"white":isCur?T.accent:"#aaa",textDecoration:isDone?"line-through":"none"}}>{sc.id}</div>
          );})}
          <span style={{fontWeight:800,fontSize:"0.85vw",marginLeft:"0.2vw",color:allDone?T.green:T.muted}}>{doneCount}/{doneTotal}</span>
        </div>
        <button onClick={handleApplyToggles} disabled={applyDisabled}
          style={{padding:"0.38vw 1vw",fontSize:"0.78vw",fontWeight:700,border:"none",borderRadius:"2vw",cursor:applyDisabled?"not-allowed":"pointer",background:applied?`linear-gradient(135deg,${T.green},${T.accent2})`:applyDisabled?"#d0d0d0":`linear-gradient(135deg,${T.accent},${T.accent2})`,color:"white"}}>
          {applied?"✔ Applied":"Apply"}
        </button>
        {!selectedScenario&&!applied&&<span style={{color:T.red,fontSize:"0.68vw"}}>← choose a scenario first</span>}
        {applied&&allocationConfirmed&&(
          <span style={{color:T.green,fontSize:"0.68vw",fontWeight:700}}>
            ✅ Allocation applied
          </span>
        )}
        <button onClick={startRobot} disabled={!canStart}
          style={{padding:"0.38vw 1vw",fontSize:"0.78vw",fontWeight:700,border:"none",borderRadius:"2vw",cursor:!canStart?"not-allowed":"pointer",background:!canStart?"#d0d0d0":startPressed?`linear-gradient(135deg,${T.green},${T.accent2})`:`linear-gradient(135deg,#007bff,${T.accent})`,color:"white"}}>
          ▶ Start
        </button>
        {applied&&!robotInitialized&&<span style={{color:T.red,fontSize:"0.68vw"}}>Initialize robot first</span>}
        {robotInitialized&&applied&&allocationConfirmed&&!startPressed&&<span style={{color:T.green,fontSize:"0.68vw",fontWeight:700}}>✅ Robot ready</span>}
        {trainingOnly && selectedScenario && !allDone && (testingMode || done.has(selectedScenario)) && (
          <button
            onClick={() => { if(onNextRun) onNextRun(); else setSelectedScenario(""); }}
            style={{marginLeft:"auto",padding:"0.38vw 1.2vw",fontSize:"0.78vw",fontWeight:800,
              background:done.has(selectedScenario)?`linear-gradient(135deg,${T.accent},${T.accent2})`:"#8a8fa3",color:"white",
              border:"none",borderRadius:"2vw",cursor:"pointer",
              boxShadow:"0 2px 8px rgba(29,158,117,0.25)"}}>
            {done.has(selectedScenario) ? "Next Training →" : "⏭ Skip to Next Training →"}
          </button>
        )}
        {trainingOnly && (allDone || testingMode) && (
          <button onClick={onFinishAll}
            style={{marginLeft:allDone?"auto":"0.4vw",padding:"0.38vw 1.2vw",fontSize:"0.8vw",fontWeight:800,
              background:allDone?`linear-gradient(135deg,${T.accent2},${T.accent2})`:"#8a8fa3",color:"white",
              border:"none",borderRadius:"2vw",cursor:"pointer"}}>
            {allDone ? "Next → Scoring" : "⏭ Skip to Scoring →"}
          </button>
        )}
        {/* ── Next Scenario button: shown on natural completion, or any time in Testing mode ── */}
        {!trainingOnly && selectedScenario && !allDone && (testingMode || done.has(selectedScenario)) && (
          <button
            onClick={() => { if(onNextRun) onNextRun(); else setSelectedScenario(""); }}
            style={{
              marginLeft:"auto",
              padding:"0.38vw 1.2vw",
              fontSize:"0.78vw",fontWeight:800,
              background:done.has(selectedScenario)?`linear-gradient(135deg,${T.accent},${T.accent2})`:"#8a8fa3",
              color:"white",border:"none",borderRadius:"2vw",cursor:"pointer",
              boxShadow:"0 2px 8px rgba(12,68,124,0.25)",
            }}>
            {done.has(selectedScenario) ? "Next Scenario →" : "⏭ Skip to Next Scenario →"}
          </button>
        )}
        {!trainingOnly && allDone && (
          <div style={{marginLeft:"auto",display:"flex",alignItems:"center",gap:"0.5vw"}}>
            {/* Efficiency summary per scenario */}
            {["A","B","C","D"].map(sc=>{
              const r=scenarioResults[sc];
              if(!r) return null;
              // Efficiency = Scenario A actual time / this scenario actual time × 100
              // A = 100% by definition. B, C, D show how much slower they were vs A.
              // Only computable once A has been completed.
              const actualT = r.executionTime;
              const timeA = scenarioResults["A"]?.executionTime ?? null;
              const eff = actualT && timeA
                ? Math.round((timeA / actualT) * 100)
                : null;
              const pss = r.prefSatisfaction ?? null;
              return(
                <div key={sc} style={{textAlign:"center",padding:"0.2vw 0.5vw",
                  background:"rgba(255,255,255,0.9)",borderRadius:"0.4vw",
                  border:`1px solid ${T.border}`}}>
                  <div style={{fontSize:"0.58vw",fontWeight:700,color:T.accent}}>Scenario {sc}</div>
                  {actualT!=null&&<div style={{fontSize:"0.58vw",color:"#444"}}>{actualT}s</div>}
                  {eff!==null&&(
                    <div style={{fontSize:"0.62vw",fontWeight:700,
                      color:eff>=95?"#27500A":eff>=80?"#633806":"#791F1F"}}>
                      {sc==="A"?"100% (ref)":eff+"%"}
                    </div>
                  )}
                  <div style={{fontSize:"0.52vw",color:T.muted}}>vs A</div>
                  {pss!=null&&<div style={{fontSize:"0.52vw",color:"#666"}}>PSS {pss}%</div>}
                </div>
              );
            })}
            <button onClick={onFinishAll} style={{padding:"0.38vw 1.2vw",fontSize:"0.8vw",fontWeight:800,background:`linear-gradient(135deg,${T.green},${T.accent2})`,color:"white",border:"none",borderRadius:"2vw",cursor:"pointer"}}>
              ✅ Finish &amp; New Participant
            </button>
          </div>
        )}
        {!trainingOnly && !allDone && testingMode && (
          <button onClick={onFinishAll}
            style={{padding:"0.32vw 0.9vw",fontSize:"0.7vw",fontWeight:700,
              background:"transparent",color:T.muted,border:`1.5px solid ${T.border}`,
              borderRadius:"2vw",cursor:"pointer"}}>
            ⏭ Skip to Finish
          </button>
        )}
      </div>
    </div>
  );
}

export { SCENARIOS, TRAININGS };
export default TopBar;
