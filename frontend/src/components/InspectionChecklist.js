import React, { useState } from "react";
import "./InspectionChecklist.css";

// ─────────────────────────────────────────────────────────────────
// 5 INSPECTION DEFINITIONS (2 of the original 7 are now combined pairs —
// both screws of the same sub-assembly are checked in ONE popup)
// ─────────────────────────────────────────────────────────────────
export const INSPECTION_TRIGGERS = {

  // 1+2 combined. Hospital roof screws — GREEN (large roof) + ORANGE (small roof)
  "Hospital_screws": {
    title: "Check screws — Hospital roof (green + orange)",
    icon: "🔩",
    screwColors: ["#388e3c", "#ef6c00"],
    subTasks: ["Hospital_green_screw", "Hospital_orange_screw"],
    subTaskLabels: {
      "Hospital_green_screw":  "the GREEN screw into the large roof",
      "Hospital_orange_screw": "the ORANGE screw into the small roof",
    },
    items: [
      { id:"hg_ok", text:"GREEN screw in the large roof hole, flush?",  critical:true },
      { id:"ho_ok", text:"ORANGE screw in the small roof hole, flush?", critical:true },
    ],
  },

  // 3+4 combined. Wheel holder screws — BROWN (left) + BLUE (right)
  "Wheel_holder_screws": {
    title: "Check screws — Wheel holder (brown + blue)",
    icon: "🔩",
    screwColors: ["#795548", "#1565c0"],
    subTasks: ["Wheel_holder_brown_screw", "Wheel_holder_blue_screw"],
    subTaskLabels: {
      "Wheel_holder_brown_screw": "the BROWN screw into the LEFT hole",
      "Wheel_holder_blue_screw":  "the BLUE screw into the RIGHT hole",
    },
    items: [
      { id:"wb_ok",    text:"BROWN screw in the LEFT hole, flush?",  critical:true },
      { id:"wbl_ok",   text:"BLUE screw in the RIGHT hole, flush?",  critical:true },
      { id:"wbl_rock", text:"Holder stays still — no rocking?",      critical:true },
    ],
  },

  // 5. Wheel locking screw (no colour) — inserted from OUTSIDE inward, finger-tight
  "Wheel_screw": {
    title: "Check wheel locking screw",
    icon: "🔩",
    screwColor: null,
    whoNote: {
      human: "You inserted the locking screw from the OUTSIDE through the wheel centre — finger-tight only.",
    },
    items: [
      { id:"ws_ok",     text:"Screw through the wheel centre, outside-in?", critical:true },
      { id:"ws_tight",  text:"Holder firmly attached — no wobble?",         critical:true },
      { id:"ws_rotate", text:"Wheel spins freely with one finger?",         critical:true },
    ],
  },

  // 6. Dovetail top — position and seating check
  "Dovetail_top": {
    title: "Check Dovetail top — position and seating",
    icon: "🔍",
    screwColor: "#7B5EA7",
    whoNote: {
      robot: "Robot slid the Dovetail top piece into position.",
      human: "You slid the Dovetail top piece into position.",
    },
    items: [
      { id:"dt_seated", text:"Fully slid in — no gap at the joint?",  critical:true },
      { id:"dt_flush",  text:"Top surface flush and level?",         critical:true },
      { id:"dt_stable", text:"Joint feels secure — no rocking?",     critical:true },
    ],
  },

  // NOTE: the final "Inspection" task's own on-screen instructions already
  // cover this checklist (pieces placed, screws flush, connectors clicked)
  // — a separate confirmation popup on top of that would just be a
  // redundant, extra step. Intentionally no trigger defined for it.
};

// Reverse lookup: individual task name → the inspection key that covers it.
// For combined entries, every sub-task maps to the SAME group key, so the
// popup only fires once — after ALL of that group's tasks are finished —
// instead of once per screw.
export const TASK_TO_INSPECTION_KEY = {};
// Group key → list of individual task names that must ALL be finished
// before that group's combined popup is allowed to fire.
export const INSPECTION_GROUPS = {};
Object.entries(INSPECTION_TRIGGERS).forEach(([key, def]) => {
  if (def.subTasks) {
    def.subTasks.forEach(st => { TASK_TO_INSPECTION_KEY[st] = key; });
    INSPECTION_GROUPS[key] = def.subTasks;
  } else {
    TASK_TO_INSPECTION_KEY[key] = key;
  }
});

// ─────────────────────────────────────────────────────────────────
// Single inspection item — CHECKED or FIXED
// ─────────────────────────────────────────────────────────────────
function InspectionItem({ item, state, onCheck, onFixed }) {
  return (
    <div className={[
      "ic-item",
      state==="checked"?"ic-item-checked":"",
      state==="fixed"?"ic-item-fixed":"",
      item.critical&&!state?"ic-item-critical":"",
    ].filter(Boolean).join(" ")}>
      <div className="ic-item-text">
        {item.critical&&!state&&<span className="ic-urgent">⚠ </span>}
        {item.text}
      </div>
      <div className="ic-item-actions">
        <button
          className={["ic-btn-check",state==="checked"?"ic-btn-active":""].join(" ")}
          onClick={()=>onCheck(item.id)} title="All correct">✓ Check</button>
        <button
          className={["ic-btn-fix",state==="fixed"?"ic-btn-active-fix":""].join(" ")}
          onClick={()=>onFixed(item.id)} title="Was wrong — fixed it">🔧 Fix</button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
// Popup prompt — rendered in App-level overlay
// ─────────────────────────────────────────────────────────────────
export function InspectionPrompt({ triggerName, assignedTo, subAssignments={}, onConfirm }) {
  const def = INSPECTION_TRIGGERS[triggerName];
  const [itemStates, setItemStates] = useState({});
  if (!def) return null;

  const allResolved = def.items.every(item => itemStates[item.id]);
  const fixedCount  = Object.values(itemStates).filter(s=>s==="fixed").length;
  const setItem = (id, s) => setItemStates(prev=>({...prev,[id]:s}));

  // Combined groups (e.g. both hospital screws) build one note covering
  // every sub-task, since each one might have been done by a different agent.
  const whoNote = def.subTasks
    ? def.subTasks
        .map(st => {
          const who = subAssignments[st]==="Robot" ? "Robot inserted" : "You inserted";
          return `${who} ${def.subTaskLabels?.[st] || st}.`;
        })
        .join(" ")
    : (def.whoNote
        ? (assignedTo==="Robot" ? def.whoNote.robot : def.whoNote.human) || def.whoNote.human || def.whoNote.robot
        : null);

  const confirmLabel = def.isFinal
    ? (allResolved ? "✓ Submit & Finish" : `Answer all items (${Object.keys(itemStates).length}/${def.items.length})`)
    : (allResolved
        ? `✓ Inspection complete${fixedCount>0?` — ${fixedCount} fixed`:""}  — continue`
        : `Mark all items (${Object.keys(itemStates).length}/${def.items.length})`);

  return (
    <div className="ic-prompt" style={{maxWidth:500,width:"100%"}}>
      {/* Header */}
      <div className="ic-prompt-header" style={{cursor:"default"}}>
        {def.screwColors ? (
          <div style={{display:"flex",gap:3,flexShrink:0}}>
            {def.screwColors.map((c,i)=>(
              <div key={i} style={{width:14,height:14,borderRadius:"50%",background:c,
                border:"2px solid rgba(0,0,0,.18)"}}/>
            ))}
          </div>
        ) : (
          <div style={{width:16,height:16,borderRadius:"50%",background:def.screwColor,
            border:"2px solid rgba(0,0,0,.18)",flexShrink:0}}/>
        )}
        <div className="ic-prompt-title-block">
          <span className="ic-prompt-title">{def.icon} {def.title}</span>
        </div>
        <span className="ic-prompt-badge">
          {def.isFinal ? "📋 Final check" : "⚠ Inspection required"}
        </span>
      </div>

      {/* Body */}
      <div className="ic-prompt-body">
        {whoNote && (
          <div className={`ic-who-note ${assignedTo==="Robot"?"ic-who-robot":"ic-who-human"}`}>
            {def.subTasks ? "🤖👤" : (assignedTo==="Robot"?"🤖":"👤")} {whoNote}
          </div>
        )}
        <div className="ic-items">
          {def.items.map(item=>(
            <InspectionItem key={item.id} item={item} state={itemStates[item.id]||null}
              onCheck={id=>setItem(id,"checked")} onFixed={id=>setItem(id,"fixed")}/>
          ))}
        </div>
        {fixedCount>0&&!def.isFinal&&(
          <div className="ic-fix-note">
            🔧 {fixedCount} item{fixedCount>1?"s":""} needed fixing
          </div>
        )}
        <button
          className={`ic-confirm-btn ${allResolved?"ic-confirm-ready":"ic-confirm-dim"}`}
          disabled={!allResolved}
          onClick={()=>allResolved&&onConfirm(triggerName,{itemStates,fixedCount,isFinal:!!def.isFinal})}>
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
// Inspection log tab
// ─────────────────────────────────────────────────────────────────
function InspectionChecklist({ completedInspections={} }) {
  const entries = Object.entries(completedInspections);
  if (entries.length===0) return (
    <div className="ic-root" style={{padding:"1vw",color:"#888",fontSize:"0.7vw"}}>
      No inspections completed yet.<br/>
      Prompts appear automatically after each screw or assembly task.
    </div>
  );
  return (
    <div className="ic-root">
      <div className="ic-header">
        <span className="ic-icon">📋</span>
        <div>
          <div className="ic-title">Inspection Log</div>
          <div className="ic-sub">{entries.length} checks · {entries.reduce((s,[,r])=>s+(r.fixedCount||0),0)} fixes</div>
        </div>
      </div>
      <div className="ic-cases">
        {entries.map(([taskName,result])=>{
          const def=INSPECTION_TRIGGERS[taskName]; if(!def) return null;
          const fixed=result.fixedCount||0;
          return (
            <div key={taskName} className={`ic-case ${fixed>0?"ic-fixed":"ic-done"}`}>
              <div className="ic-case-top">
                {def.screwColors ? (
                  <div style={{display:"flex",gap:2,flexShrink:0}}>
                    {def.screwColors.map((c,i)=>(
                      <div key={i} style={{width:10,height:10,borderRadius:"50%",background:c,
                        border:"1px solid rgba(0,0,0,.15)"}}/>
                    ))}
                  </div>
                ) : (
                  <div style={{width:12,height:12,borderRadius:"50%",background:def.screwColor,
                    border:"1px solid rgba(0,0,0,.15)",flexShrink:0}}/>
                )}
                <span className="ic-num" style={{background:fixed>0?"#EF9F27":"#43c6ac",color:"white"}}>
                  {fixed>0?"🔧":"✓"}
                </span>
                <div className="ic-case-title-wrap">
                  <span className="ic-case-title">{def.title}</span>
                  {fixed>0
                    ?<span className="ic-badge-fixed">{fixed} fix{fixed>1?"es":""}</span>
                    :<span style={{fontSize:"0.58vw",color:"#27500A",background:"#EAF3DE",padding:"1px 6px",borderRadius:"20px"}}>all correct</span>
                  }
                </div>
              </div>
              <div style={{paddingLeft:"2vw",paddingBottom:"0.3vw"}}>
                {def.items.map(item=>{
                  const s=result.itemStates?.[item.id];
                  return (
                    <div key={item.id} style={{fontSize:"0.6vw",color:s==="fixed"?"#633806":s==="checked"?"#27500A":"#888",display:"flex",gap:"0.3vw",margin:"0.1vw 0"}}>
                      <span>{s==="fixed"?"🔧":s==="checked"?"✓":"—"}</span><span>{item.text}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default InspectionChecklist;
