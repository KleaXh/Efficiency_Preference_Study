import React, { useState } from "react";
import axios from "axios";

const TRAININGS = [
  {
    id: "T1",
    label: "Training 1 — Robot does everything",
    color: "#1D9E75",
    bg: "#E1F5EE",
    border: "#97C459",
    description: "In this training the robot performs all tasks. Your role is to observe, monitor the robot, and complete the inspection checks when prompted.",
    yourRole: "Watch and inspect",
    robotRole: "Performs all flexible tasks",
  },
  {
    id: "T2",
    label: "Training 2 — You do everything",
    color: "#0C447C",
    bg: "#E6F1FB",
    border: "#85B7EB",
    description: "In this training you perform all tasks yourself without the robot. This gives you a baseline understanding of the full assembly and each task's difficulty.",
    yourRole: "Performs all tasks",
    robotRole: "Idle — only watches",
  },
  {
    id: "T3",
    label: "Training 3 — Pre-defined collaboration",
    color: "#534AB7",
    bg: "#EEEDFE",
    border: "#AFA9EC",
    description: "In this training tasks are split using a fixed pre-defined allocation. This is your first experience of true collaboration — tasks run in parallel where dependencies allow.",
    yourRole: "Performs your assigned tasks",
    robotRole: "Performs robot-assigned tasks in parallel",
  },
];

export default function TrainingPage({ participantId, onComplete }) {
  const [current,  setCurrent]  = useState(0);
  const [statuses, setStatuses] = useState(["idle","idle","idle"]);
  const [applied,  setApplied]  = useState(false);
  const [started,  setStarted]  = useState(false);
  const [finished, setFinished] = useState(false);
  const [sel,      setSel]      = useState("");

  const tr = TRAININGS[current];

  const markDone = () => {
    const next = [...statuses];
    next[current] = "done";
    setStatuses(next);
    setApplied(false);
    setStarted(false);
    setFinished(false);
    setSel("");
    if (current < 2) setCurrent(current + 1);
  };

  const handleFinish = () => {
    setFinished(true);
    setTimeout(markDone, 600);
  };

  return (
    <div style={{
      minHeight:"100vh",background:"linear-gradient(135deg,#f0f4ff 0%,#e8fff8 100%)",
      display:"flex",flexDirection:"column",alignItems:"center",
      padding:"2rem 1rem",fontFamily:"-apple-system,sans-serif",
    }}>

      {/* Header */}
      <div style={{maxWidth:720,width:"100%",marginBottom:"1.4rem",
        display:"flex",justifyContent:"space-between",alignItems:"center"}}>
        <div>
          <h1 style={{fontSize:"1.5rem",fontWeight:600,color:"#0C447C",margin:0}}>Training Phase</h1>
          <p style={{fontSize:"0.85rem",color:"#888",margin:"0.2rem 0 0"}}>
            Participant: <strong style={{color:"#0C447C"}}>{participantId || "—"}</strong>
          </p>
        </div>
        {/* Progress dots */}
        <div style={{display:"flex",gap:"0.6rem",alignItems:"center"}}>
          {TRAININGS.map((t,i) => (
            <div key={t.id} style={{
              width:38,height:38,borderRadius:"50%",
              display:"flex",alignItems:"center",justifyContent:"center",
              fontSize:"0.78rem",fontWeight:700,
              background: statuses[i]==="done" ? "#b0bec5" : i===current ? t.color : "#e8ecf0",
              color: statuses[i]==="done" || i===current ? "white" : "#aaa",
              border: i===current ? `2.5px solid ${t.color}` : "none",
            }}>
              {statuses[i]==="done" ? "✓" : t.id}
            </div>
          ))}
        </div>
      </div>

      {/* Current training card */}
      <div style={{
        maxWidth:720,width:"100%",background:"white",borderRadius:"16px",
        padding:"2rem 2.5rem",boxShadow:"0 4px 24px rgba(0,0,0,0.07)",
        border:`2px solid ${tr.border}`,
      }}>
        <div style={{
          display:"inline-flex",alignItems:"center",gap:"0.5rem",
          background:tr.bg,borderRadius:"30px",padding:"0.35rem 1rem",marginBottom:"1rem",
        }}>
          <div style={{width:10,height:10,borderRadius:"50%",background:tr.color}}/>
          <span style={{fontSize:"0.88rem",fontWeight:600,color:tr.color}}>{tr.label}</span>
        </div>

        <p style={{fontSize:"0.92rem",lineHeight:1.75,color:"#444",marginBottom:"1.2rem"}}>
          {tr.description}
        </p>

        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0.8rem",marginBottom:"1.4rem"}}>
          <div style={{background:tr.bg,borderRadius:"10px",padding:"0.8rem 1rem",border:`1px solid ${tr.border}`}}>
            <div style={{fontSize:"0.75rem",fontWeight:600,color:tr.color,marginBottom:"0.2rem"}}>👤 Your role</div>
            <div style={{fontSize:"0.85rem",color:"#444"}}>{tr.yourRole}</div>
          </div>
          <div style={{background:"#F1EFE8",borderRadius:"10px",padding:"0.8rem 1rem",border:"1px solid #D3D1C7"}}>
            <div style={{fontSize:"0.75rem",fontWeight:600,color:"#5F5E5A",marginBottom:"0.2rem"}}>🤖 Robot role</div>
            <div style={{fontSize:"0.85rem",color:"#444"}}>{tr.robotRole}</div>
          </div>
        </div>

        {/* Step 1 — select */}
        {!applied && (
          <div style={{marginBottom:"1rem"}}>
            <label style={{fontSize:"0.85rem",fontWeight:600,color:"#444",display:"block",marginBottom:"0.4rem"}}>
              Step 1 — Select this training scenario:
            </label>
            <div style={{display:"flex",gap:"0.6rem",alignItems:"center"}}>
              <select value={sel} onChange={e=>setSel(e.target.value)}
                style={{padding:"0.45rem 0.8rem",fontSize:"0.88rem",borderRadius:"8px",
                  border:"1.5px solid #dde3f0",color:"#1a1a2e",cursor:"pointer"}}>
                <option value="">— choose —</option>
                <option value={tr.id}>{tr.id}</option>
              </select>
              <button onClick={()=>sel&&setApplied(true)} disabled={!sel}
                style={{padding:"0.45rem 1.2rem",fontSize:"0.88rem",fontWeight:600,
                  background:sel?tr.color:"#e0e0e0",color:"white",border:"none",
                  borderRadius:"8px",cursor:sel?"pointer":"not-allowed"}}>
                Apply
              </button>
            </div>
          </div>
        )}

        {/* Step 2 — start */}
        {applied && !started && (
          <div style={{marginBottom:"1rem"}}>
            <div style={{background:tr.bg,border:`1px solid ${tr.border}`,borderRadius:"10px",
              padding:"0.8rem 1rem",marginBottom:"0.8rem",fontSize:"0.85rem",color:tr.color}}>
              ✅ <strong>{tr.id}</strong> selected. Press Start when you are ready.
            </div>
            <button onClick={()=>setStarted(true)}
              style={{padding:"0.55rem 1.8rem",fontSize:"0.9rem",fontWeight:600,
                background:`linear-gradient(135deg,${tr.color},#0C447C)`,color:"white",
                border:"none",borderRadius:"30px",cursor:"pointer"}}>
              ▶ Start {tr.id}
            </button>
          </div>
        )}

        {/* Step 3 — running */}
        {started && !finished && (
          <div>
            <div style={{background:"#fff3e0",border:"1px solid #ffe082",borderRadius:"10px",
              padding:"0.8rem 1rem",marginBottom:"1rem",fontSize:"0.88rem",color:"#633806"}}>
              ⏱ <strong>{tr.id} is running.</strong> Complete the assembly, then press Finish.
            </div>
            <button onClick={handleFinish}
              style={{padding:"0.55rem 1.8rem",fontSize:"0.9rem",fontWeight:600,
                background:"#4caf50",color:"white",border:"none",borderRadius:"30px",cursor:"pointer"}}>
              ✅ Finish {tr.id}
            </button>
          </div>
        )}

        {finished && (
          <div style={{background:"#EAF3DE",border:"1px solid #97C459",borderRadius:"10px",
            padding:"0.8rem 1rem",fontSize:"0.88rem",color:"#27500A"}}>
            ✓ {tr.id} complete — {current < 2 ? "moving to next training…" : "all trainings done!"}
          </div>
        )}
      </div>

      {/* Next button — always visible */}
      <div style={{maxWidth:720,width:"100%",marginTop:"1.2rem",display:"flex",justifyContent:"flex-end"}}>
        <button onClick={onComplete}
          style={{padding:"0.6rem 2rem",fontSize:"0.92rem",fontWeight:600,
            background:"linear-gradient(135deg,#1D9E75,#0C447C)",color:"white",
            border:"none",borderRadius:"30px",cursor:"pointer"}}>
          Next → Scoring explanation
        </button>
      </div>

    </div>
  );
}
