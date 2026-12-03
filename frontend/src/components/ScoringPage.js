import React, { useState, useEffect, useCallback } from "react";
import "./ScoringPage.css";

const DRAFT_KEY = "taskmind_draft_scores_v3"; // v3 = 0-8 scale, 18 tasks
const saveDraft = s => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(s)); } catch {} };
const loadDraft = () => {
  try {
    const raw = JSON.parse(localStorage.getItem(DRAFT_KEY) || "{}");
    // Only restore scores that are valid integers in the 0-8 range
    const valid = {};
    Object.entries(raw).forEach(([k,v]) => {
      const n = Number(v);
      if(Number.isInteger(n) && n >= 0 && n <= 8) valid[k] = n;
    });
    return valid;
  } catch { return {}; }
};

// Fixed: Bridge rod(9), Wheel_screw(16), Inspection(22). T15 Wheel now flexible.
const FIXED_IDS = new Set(["8","15","21"]); // T8 Bridge rod, T15 Wheel screw, T21 Inspection
// All flexible tasks are scored — no unscored exceptions

// Human-readable display names for the scoring list (right panel)
// Format: "<Structure>: <part>" — the prefix matches the graph so participants
// can immediately see which physical assembly a task belongs to.
const TASK_DISPLAY_NAMES = {
  "Hospital_base":              "Hospital: Base",
  "Hospital_big_top":           "Hospital: Large roof",
  "Hospital_small_top":         "Hospital: Small roof",
  "Hospital_green_screw":       "Hospital: Large top — Green",
  "Hospital_orange_screw":      "Hospital: Small top — Orange",
  "Bridge_triangle_roof":       "Bridge: Triangle roof",
  "Bridge_flat_roof":           "Bridge: Flat roof",
  "Bridge_rod_placement":       "Bridge: Rod (fixed)",
  "Dovetail_buttom":            "Dovetail: Bottom piece",
  "Dovetail_top":               "Dovetail: Top piece",
  "Wheel_holder":               "Wheel: Holder bracket",
  "Wheel_holder_brown_screw":   "Wheel: Holder — Brown (left)",
  "Wheel_holder_blue_screw":    "Wheel: Holder — Blue (right)",
  "Wheel":                      "Wheel: Attach wheel",
  "Wheel_screw":                "Wheel: Locking screw (fixed)",
  "Triangle":                   "Triangle piece",
  "Snap_buttom":                "Snap: Bottom layer",
  "Snap_middle":                "Snap: Middle layer",
  "Snap_top":                   "Snap: Top layer",
  "Museum":                     "Museum piece",
  "Inspection":                 "Final inspection (fixed)",
};

const NODES = {
  "start": { cx:48,  cy:430, w:60,  h:60, shape:"circle",  label:"Start" },
  "end":   { cx:1155,cy:430, w:60,  h:60, shape:"circle",  label:"End"   },
  "1":  { cx:185, cy:65,  w:138, h:40, shape:"rect",    label:"Hospital: Base",          screwColor:null },
  "2":  { cx:395, cy:38,  w:155, h:40, shape:"rect",    label:"Hospital: Large roof",    screwColor:null },
  "3":  { cx:395, cy:98,  w:155, h:40, shape:"rect",    label:"Hospital: Small roof",    screwColor:null },
  "4":  { cx:610, cy:38,  w:138, h:44, shape:"screw",   label:"Hospital: Large top (Green)",  screwColor:"#388e3c" },
  "5":  { cx:610, cy:98,  w:138, h:44, shape:"screw",   label:"Hospital: Small top (Orange)", screwColor:"#ef6c00" },
  "6":  { cx:185, cy:185, w:158, h:40, shape:"rect",    label:"Bridge: Triangle roof",   screwColor:null },
  "7":  { cx:185, cy:240, w:148, h:40, shape:"rect",    label:"Bridge: Flat roof",       screwColor:null },
  "8":  { cx:435, cy:212, w:145, h:44, shape:"diamond", label:"Bridge: Rod (fixed)",     screwColor:null },
  "9":  { cx:185, cy:318, w:148, h:40, shape:"rect",    label:"Dovetail: Bottom",        screwColor:null },
  "10": { cx:400, cy:318, w:130, h:40, shape:"rect",    label:"Dovetail: Top",           screwColor:null },
  "11": { cx:185, cy:408, w:128, h:40, shape:"rect",    label:"Wheel: Holder",           screwColor:null },
  "12": { cx:395, cy:380, w:128, h:44, shape:"screw",   label:"Wheel: Brown (left)",     screwColor:"#795548" },
  "13": { cx:395, cy:436, w:125, h:44, shape:"screw",   label:"Wheel: Blue (right)",     screwColor:"#1565c0" },
  "14": { cx:610, cy:408, w:88,  h:40, shape:"rect",    label:"Wheel: Attach",           screwColor:null },
  "15": { cx:815, cy:408, w:130, h:44, shape:"diamond", label:"Wheel: Locking screw (fixed)", screwColor:null },
  "16": { cx:290, cy:496, w:108, h:40, shape:"rect",    label:"Triangle piece",          screwColor:null },
  "17": { cx:185, cy:578, w:125, h:40, shape:"rect",    label:"Snap: Bottom",            screwColor:null },
  "18": { cx:375, cy:578, w:125, h:40, shape:"rect",    label:"Snap: Middle",            screwColor:null },
  "19": { cx:558, cy:578, w:120, h:40, shape:"rect",    label:"Snap: Top",               screwColor:null },
  "20": { cx:370, cy:658, w:108, h:40, shape:"rect",    label:"Museum piece",            screwColor:null },
  "21": { cx:1005,cy:430, w:120, h:48, shape:"diamond", label:"Final inspection",        screwColor:null },
};

const EDGES = [
  ["start","1","right","left",[],"Hospital"],
  ["start","6","right","left",[[110,185]],"Bridge"],
  ["start","7","right","left",[[110,240]],""],
  ["start","9","right","left",[[110,318]],"Dovetail"],
  ["start","11","right","left",[[110,408]],"Wheel"],
  ["start","16","right","left",[[110,496]],"Triangle"],
  ["start","17","right","left",[[110,578]],"Snap"],
  ["start","20","right","left",[[110,658]],"Museum"],
  ["1","2","right","left",[[290,38]],""],
  ["1","3","right","left",[[290,98]],""],
  ["2","4","right","left",[],""],
  ["3","5","right","left",[],""],
  ["6","8","right","left",[],""],
  ["7","8","right","left",[[330,240],[330,212]],""],
  ["9","10","right","left",[],""],
  ["11","12","right","left",[[290,380]],""],
  ["11","13","right","left",[[290,436]],""],
  ["12","14","right","left",[[500,380]],""],
  ["13","14","right","left",[[500,436]],""],
  ["14","15","right","left",[],""],
  ["17","18","right","left",[],""],
  ["18","19","right","left",[],""],
  ["5","21","right","left",[[690,38],[878,38],[878,430]],""],
  ["4","21","right","left",[[690,38],[878,38],[878,430]],""],
  ["8","21","right","left",[[533,212],[896,212],[896,430]],""],
  ["10","21","right","left",[[503,318],[912,318],[912,430]],""],
  ["15","21","right","left",[[916,408],[928,408],[928,430]],""],
  ["16","21","right","left",[[340,496],[944,496],[944,430]],""],
  ["19","21","right","left",[[637,578],[960,578],[960,430]],""],
  ["20","21","right","left",[[459,658],[976,658],[976,430]],""],
  ["21","end","right","left",[],""],
];

const DEPS = {
  "2":["1"],"3":["1"],
  "4":["2"],"5":["3"],
  "8":["6","7"],
  "10":["9"],
  "12":["11"],"13":["11"],"14":["12","13"],"15":["14"],
  "18":["17"],"19":["18"],
};
const REV_DEPS = {};
Object.entries(DEPS).forEach(([t,ds]) => ds.forEach(d => { if(!REV_DEPS[d]) REV_DEPS[d]=[]; REV_DEPS[d].push(t); }));

function getRelated(id) {
  const rel = new Set([id]);
  const q = [id];
  while(q.length){ const cur=q.shift(); [...(DEPS[cur]||[]),...(REV_DEPS[cur]||[])].forEach(r=>{ if(!rel.has(r)){ rel.add(r); q.push(r); } }); }
  return rel;
}

function nodePort(id, port) {
  const n=NODES[id]; if(!n) return [0,0];
  const {cx,cy,w,h,shape}=n; const hw=w/2,hh=h/2;
  if(shape==="circle"){ const r=w/2; if(port==="right")return[cx+r,cy]; if(port==="left")return[cx-r,cy]; }
  if(port==="right")return[cx+hw,cy]; if(port==="left")return[cx-hw,cy];
  return[cx,cy];
}

function buildPath(f,t,fp,tp,wpts) {
  const [fx,fy]=nodePort(f,fp); const [tx,ty]=nodePort(t,tp);
  const pts=[[fx,fy],...wpts,[tx,ty]];
  if(pts.length===2){ const mx=(fx+tx)/2; return `M${fx},${fy} C${mx},${fy} ${mx},${ty} ${tx},${ty}`; }
  return "M"+pts.map(p=>p.join(",")).join(" L");
}

function SvgNode({id,hovered,related,onHover,onLeave}) {
  const n=NODES[id]; if(!n) return null;
  const {cx,cy,w,h,shape,label}=n;
  const isFixed=FIXED_IDS.has(id); const isCtrl=id==="start"||id==="end";
  const isHov=hovered===id; const isRel=related.has(id); const isDimmed=hovered&&!isRel;
  const baseColor=isCtrl?"#43c6ac":isFixed?"#c2185b":"#5a7ef5";
  const baseFill=isCtrl?"#e0f5ee":isFixed?"#fce4ec":"#e8f0fe";
  const hlFill=isCtrl?"#b2dfdb":isFixed?"#f8bbd0":"#c5d8ff";
  const hlStroke=isCtrl?"#00897b":isFixed?"#ad1457":"#2a4aab";
  const fill=(isHov||isRel)?hlFill:baseFill;
  const stroke=(isHov||isRel)?hlStroke:baseColor;
  const opacity=isDimmed?0.2:1;
  const scale=isHov?1.1:isRel?1.04:1;
  const sw=isHov?3.5:isRel?2.8:isCtrl?2.5:1.8;
  const hw=w/2,hh=h/2;
  const parts=label.split(" ");
  const line1=parts.slice(0,Math.ceil(parts.length/2)).join(" ");
  const line2=parts.length>2?parts.slice(Math.ceil(parts.length/2)).join(" "):null;
  const transform=`translate(${cx},${cy}) scale(${scale}) translate(${-cx},${-cy})`;
  const handlers={onMouseEnter:()=>onHover(id),onMouseLeave:onLeave,style:{cursor:"pointer",transition:"opacity 0.2s"}};
  if(shape==="circle") return(<g transform={transform} opacity={opacity} {...handlers}><circle cx={cx} cy={cy} r={w/2} fill={fill} stroke={stroke} strokeWidth={sw}/><text x={cx} y={cy+4} textAnchor="middle" fontSize="11" fontWeight="800" fill="#1a1a2e">{label}</text></g>);
  // Screw shape: coloured circle (the screw head) with cross-slot detail
  if(shape==="screw"){ const sc=n.screwColor||"#888";
    return(<g transform={transform} opacity={opacity} {...handlers}>
      <rect x={cx-hw} y={cy-hh} width={w} height={h} rx="6" fill={fill} stroke={sc} strokeWidth={isHov?2.5:1.5}/>
      <circle cx={cx-hw+16} cy={cy} r={10} fill={sc}/>
      <line x1={cx-hw+10} y1={cy} x2={cx-hw+22} y2={cy} stroke="rgba(255,255,255,0.8)" strokeWidth="2"/>
      <line x1={cx-hw+16} y1={cy-6} x2={cx-hw+16} y2={cy+6} stroke="rgba(255,255,255,0.8)" strokeWidth="2"/>
      <text x={cx+4} y={cy-hh+11} textAnchor="middle" fontSize="7" fontWeight="800" fill={sc}>T{id}</text>
      <text x={cx+6} y={cy+4} textAnchor="middle" fontSize="8" fontWeight="700" fill="#1a1a2e">{line1}</text>
    </g>);
  }
  if(shape==="diamond"){ const pts=`${cx},${cy-hh} ${cx+hw},${cy} ${cx},${cy+hh} ${cx-hw},${cy}`;
    return(<g transform={transform} opacity={opacity} {...handlers}><polygon points={pts} fill={fill} stroke={stroke} strokeWidth={sw}/><text x={cx-hw+8} y={cy-hh+11} fontSize="7.5" fontWeight="800" fill={stroke}>T{id}</text><text x={cx} y={line2?cy-2:cy+4} textAnchor="middle" fontSize="8" fontWeight="700" fill="#1a1a2e">{line1}</text>{line2&&<text x={cx} y={cy+10} textAnchor="middle" fontSize="8" fontWeight="700" fill="#1a1a2e">{line2}</text>}</g>);}
  return(<g transform={transform} opacity={opacity} {...handlers}><rect x={cx-hw} y={cy-hh} width={w} height={h} rx="7" fill={fill} stroke={stroke} strokeWidth={sw}/><text x={cx} y={cy-hh+12} textAnchor="middle" fontSize="7.5" fontWeight="800" fill={stroke}>T{id}</text><text x={cx} y={line2?cy+1:cy+6} textAnchor="middle" fontSize="9" fontWeight="700" fill="#1a1a2e">{line1}</text>{line2&&<text x={cx} y={cy+13} textAnchor="middle" fontSize="9" fontWeight="700" fill="#1a1a2e">{line2}</text>}</g>);
}

function TaskGraphic({tasks,hovered,related,onHover,onLeave}) {
  if(!tasks||tasks.length===0) return <div className="sp-graph-empty">Loading…</div>;
  const edgeDimmed=(f,t)=>hovered&&!related.has(f)&&!related.has(t);
  const edgeColor=(f,t)=>(FIXED_IDS.has(f)||FIXED_IDS.has(t))?"#c2185b":"#5a7ef5";
  const edgeMarker=(f,t)=>(FIXED_IDS.has(f)||FIXED_IDS.has(t))?"url(#arr-red)":"url(#arr-blue)";
  return(
    <div className="sp-svg-diagram-wrap">
      <div className="sp-svg-legend">
        <span className="sp-svg-leg sp-svg-leg--flex">🔵 Flexible</span>
        <span className="sp-svg-leg sp-svg-leg--fixed">🌸 Fixed to Human 🔒</span>
        <span className="sp-svg-leg sp-svg-leg--ctrl">🟢 Start / End</span>
      </div>
      <div className="sp-svg-scroll">
        <svg viewBox="0 0 1210 720" width="100%" style={{width:"100%",maxWidth:"100%",display:"block"}} xmlns="http://www.w3.org/2000/svg">
          <defs>
            <marker id="arr-grey" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><polygon points="0 0,7 3.5,0 7" fill="#9db0d4"/></marker>
            <marker id="arr-blue" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><polygon points="0 0,7 3.5,0 7" fill="#5a7ef5"/></marker>
            <marker id="arr-red"  markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><polygon points="0 0,7 3.5,0 7" fill="#c2185b"/></marker>
          </defs>
          {[
            ["Hospital", 14, 126, "#f0f4ff"],
            ["Bridge",  174,  96, "#f5f0ff"],
            ["Dovetail",316,  54, "#f0fdf4"],
            ["Wheel",   410,  98, "#fff8f0"],
            ["Triangle",506,  56, "#f5f0ff"],
            ["Snap",    596,  64, "#f0f4ff"],
            ["Museum",  696,  52, "#f0fdf4"],
          ].map(([lbl,y,ht,bg])=>(
            <g key={lbl}><rect x={0} y={y} width={1260} height={ht} fill={bg} rx="4" opacity="0.45"/>
            <text x={1258} y={y+ht/2+4} textAnchor="end" fontSize="9" fill="#b0b8d0" fontStyle="italic" fontWeight="600">{lbl}</text></g>
          ))}
          {EDGES.map(([f,t,fp,tp,wpts,lbl],i)=>{
            const dimmed=edgeDimmed(f,t); const isRel=hovered&&(related.has(f)||related.has(t));
            const d=buildPath(f,t,fp,tp,wpts); const [lx,ly]=wpts.length?[wpts[Math.floor(wpts.length/2)][0],wpts[Math.floor(wpts.length/2)][1]-7]:[(nodePort(f,fp)[0]+nodePort(t,tp)[0])/2,(nodePort(f,fp)[1]+nodePort(t,tp)[1])/2-7];
            return(<g key={i} opacity={dimmed?0.1:1} style={{transition:"opacity 0.2s"}}><path d={d} fill="none" stroke={isRel?edgeColor(f,t):"#9db0d4"} strokeWidth={isRel?1.8:1.1} markerEnd={isRel?edgeMarker(f,t):"url(#arr-grey)"}/>{lbl&&!dimmed&&<text x={lx} y={ly} textAnchor="middle" fontSize="7.5" fill={isRel?edgeColor(f,t):"#7a90b8"} fontStyle="italic">{lbl}</text>}</g>);
          })}
          {Object.keys(NODES).map(id=><SvgNode key={id} id={id} hovered={hovered} related={related} onHover={onHover} onLeave={onLeave}/>)}
        </svg>
      </div>
    </div>
  );
}

function ScoringPage({ onComplete, onBack, participantId=null, showTimings=false }) {
  const [tasks,setTasks]=useState([]);
  // Always start with a clean slate — no pre-filled scores from previous sessions.
  // Fixed tasks get auto-scored 8 via the useEffect below.
  // Flexible tasks must always be scored manually by the participant.
  const [scores,setScores]=useState({});
  const [locked,setLocked]=useState(false);
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(true);
  const [fetchError,setFetchError]=useState("");
  const [hovered,setHovered]=useState(null);
  const related=hovered?getRelated(hovered):new Set();
  const onHover=useCallback(id=>setHovered(id),[]);
  const onLeave=useCallback(()=>setHovered(null),[]);

  useEffect(()=>{
    setLoading(true);
    fetch("http://localhost:8000/tasks")
      .then(r=>{if(!r.ok)throw new Error("HTTP "+r.status);return r.json();})
      .then(data=>{
        const wm=data.map(t=>({...t,assignedTo:t.fixedToHuman?"Human":"Unassigned",sliderValue:t.fixedToHuman?0:5}));
        setTasks(wm);
        setScores(prev=>{ const next={...prev}; wm.forEach(t=>{ if(t.fixedToHuman && next[t.id]===undefined) next[t.id]=8; }); return next; });
        setLoading(false);
      }).catch(()=>{setFetchError("⚠️ Could not reach backend at localhost:8000.");setLoading(false);});
  },[]);

  useEffect(()=>{saveDraft(scores);},[scores]);

  const scorable=tasks.filter(t=>!t.fixedToHuman);
  // Pool: values 1–8, each usable exactly twice → 16 tokens for 16 flexible tasks
  // Scores ≤4 → robot in Scenario D · scores ≥5 → human
  // 18 flexible tasks — values 0-8 each twice = 18 tokens
const SCORE_POOL = [0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8];
  const usedScores = scorable.map(t=>scores[t.id]).filter(v=>v!==undefined);
  // Count remaining uses per value
  const poolRemaining = {};
  SCORE_POOL.forEach(v => { poolRemaining[v] = (poolRemaining[v]||0)+1; });
  usedScores.forEach(v => { if(poolRemaining[v]>0) poolRemaining[v]--; });
  const used = new Set(Object.keys(poolRemaining).filter(k=>poolRemaining[k]===0).map(Number));
  const scoredCount=scorable.filter(t=>scores[t.id]!==undefined).length;
  const allScored=scorable.length>0&&scoredCount===scorable.length;

  const handleScore=(taskId,value)=>{
    if(locked)return;
    setScores(prev=>{
      const next={...prev};
      const task=tasks.find(t=>t.id===taskId);
      if(task?.fixedToHuman)return prev;
      // Clicking the already-selected value deselects it
      if(next[taskId]===value){ delete next[taskId]; return next; }
      // Count how many OTHER tasks already have this value
      const countUsed=scorable.filter(t=>t.id!==taskId&&next[t.id]===value).length;
      const maxAllowed=2; // each value 1-8 can be used exactly twice
      // Block if both uses are already taken by other tasks
      if(countUsed>=maxAllowed) return prev;
      next[taskId]=value;
      return next;
    });
  };

  const handleApply=()=>{
    if(!allScored){setError(`Score all tasks first (${scoredCount}/${scorable.length} done).`);return;}
    setError("");setLocked(true);
  };

  const handleContinue=()=>{try{localStorage.removeItem(DRAFT_KEY);}catch{}onComplete(scores);};

  return(
    <div className="sp-root">
      <div className="sp-header">
        <div className="sp-header-left">
          <button className="sp-back-btn" onClick={onBack}>← Back</button>
          <div>
            <h1 className="sp-title">Score the Tasks</h1>
            <div style={{background:"#E6F1FB",border:"1px solid #85B7EB",borderRadius:"0.5vw",
  padding:"0.5vw 0.8vw",marginBottom:"0.6vw",fontSize:"0.68vw",color:"#0C447C",lineHeight:1.5}}>
  <strong>0</strong> = robot does it · <strong>8</strong> = you do it. Each value used <strong>twice</strong>.
  🔒 Fixed tasks are pre-scored 8.
</div>
</div>
        </div>
      </div>
      {loading&&<div className="sp-loading">Loading…</div>}
      {fetchError&&<div className="sp-fetch-error">{fetchError}</div>}
      {!loading&&!fetchError&&(
        <div className="sp-body">
          <div className="sp-left">
            <h2 className="sp-section-title">Task Dependencies</h2>
            <TaskGraphic tasks={tasks} hovered={hovered} related={related} onHover={id=>setHovered(id)} onLeave={()=>setHovered(null)}/>
          </div>
          <div className="sp-right">
            <h2 className="sp-section-title">Assign Scores</h2>
            <div className="sp-legend">
              <span className="sp-legend-item sp-free-dot">● Scorable</span>
              <span className="sp-legend-item sp-locked-dot">🔒 Fixed (auto=8)</span>
            </div>
            {/* Progress only — no pool shown to participant */}
            <div style={{fontSize:"0.65vw",color:"#888",padding:"0.15vw 0.5vw",
              textAlign:"right",letterSpacing:"0.02em"}}>
              {/*{usedScores.length} / {SCORE_POOL.length} scored */}
            </div>
            <div className="sp-score-list">
              {tasks.map(task=>{
                const isFixed=task.fixedToHuman;
 const cur=scores[task.id];
                const tid=String(task.id); const isHov=hovered===tid; const isRel=related.has(tid); const isDimmed=hovered&&!isRel;
                return(
                  <div key={task.id}
                    className={["sp-score-row",isFixed?"sp-row-locked":"",locked?"sp-row-frozen":"",isHov?(isFixed?"sp-row-hovered sp-row-hovered--fixed":"sp-row-hovered"):"",isRel&&!isHov?(isFixed?"sp-row-related sp-row-related--fixed":"sp-row-related"):"",isDimmed?"sp-row-dimmed":""].filter(Boolean).join(" ")}
                    style={{transition:"all 0.15s"}}>
                    <div className="sp-row-label">
                      <span className="sp-row-id">T{task.id}</span>
                      <span className="sp-row-name">{TASK_DISPLAY_NAMES[task.name] || task.name.replace(/_/g," ")}</span>
                      {isFixed&&<span className="sp-row-lock">🔒</span>}
                      {showTimings&&task.time_human&&(
                        <span style={{fontSize:"0.55vw",color:"#aaa",marginLeft:"0.2vw",flexShrink:0}}
                          title={task.time_robot?`Human ~${task.time_human}s · Robot ~${task.time_robot}s`:`Human only ~${task.time_human}s`}>
                          H:~{task.time_human}s{task.time_robot?` R:~${task.time_robot}s`:" (human only)"}
                        </span>
                      )}
                    </div>
                    <div className="sp-btn-group" style={{display:"flex",flexDirection:"row",flexWrap:"nowrap",gap:"0.18vw",alignItems:"center"}}>
                      {[0,1,2,3,4,5,6,7,8].map(n=>{
                        const usedCount=scorable.filter(t=>t.id!==task.id&&scores[t.id]===n).length;
                        const isSel=cur===n;
                        const isExhausted=!isFixed&&!isSel&&usedCount>=2;
                        const isDis=locked||isFixed||isExhausted;
                        const remaining=Math.max(0,2-usedCount-(isSel?1:0));
                        return(
                          <div key={n} style={{position:"relative",display:"inline-flex",flexDirection:"column",alignItems:"center",gap:"0.05vw"}}>
                            <button
                              className={["sp-score-btn",isSel?"sp-selected":"",isExhausted?"sp-used":"",isDis&&!isSel?"sp-disabled":"",locked?"sp-locked-btn":""].filter(Boolean).join(" ")}
                              onClick={()=>!isDis&&handleScore(task.id,n)}
                              disabled={isDis}
                              title={
                                locked?"Locked":
                                isFixed?"Fixed at 8 (auto)":
                                isExhausted?`${n} — both uses already taken`:
                                isSel?"Click to deselect":
                                n===8?"Strongly prefer to do it myself":
                                n===0?"Strongly prefer the robot does this":
                                `${n} — preference score`
                              }
                            >
                              {n}
                            </button>
                            {/* Remaining uses indicator: ○○ = 2 free, ●○ = 1 used, ●● = both used */}
                            {!isFixed&&(
                              <span style={{fontSize:"0.38vw",color:isExhausted?"#ccc":isSel?"#185FA5":"#999",letterSpacing:"0.05vw"}}>
                                {remaining===2?"○○":remaining===1?"●○":"●●"}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            {error&&<p className="sp-error">{error}</p>}
            <div className="sp-actions">
              {!locked?(
                <button className={`sp-apply-btn ${allScored?"sp-apply-ready":"sp-apply-dim"}`} onClick={handleApply}>
                  {allScored?"✔ Apply Scores":`Apply Scores — ${scoredCount}/${scorable.length} scored`}
                </button>
              ):(
                <>
                  <div className="sp-locked-notice">✅ Scores applied</div>
                  <div className="sp-action-row">
                    <button className="sp-rescore-btn" onClick={()=>{setLocked(false);setError("");}}>✏️ Re-score</button>
                    <button className="sp-continue-btn" onClick={handleContinue}>Continue to Experiment →</button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default ScoringPage;
