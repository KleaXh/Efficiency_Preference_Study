import React, { useState, useEffect } from "react";
import "./GraphicalTaskSequence.css";

const GROUP_ORDER = ["Hospital","Bridge","Dovetail","Wheel","Triangle","Snap","Museum","Inspection"];
const GROUP_COLORS = {
  Hospital:"#1D9E75", Bridge:"#534AB7", Dovetail:"#3B6D11",
  Wheel:"#0C447C", Triangle:"#854F0B", Snap:"#185FA5",
  Museum:"#0F6E56", Inspection:"#791F1F"
};

const SCREW_COLORS = {
  Hospital_green_screw:"#388e3c", Hospital_orange_screw:"#ef6c00",
  Wheel_holder_brown_screw:"#795548", Wheel_holder_blue_screw:"#1565c0"
  // Wheel_screw intentionally has no entry — it has no colour (plain/clear),
  // so it renders with the normal task-state styling instead of a fake tint.
};

function GraphicalTaskSequence({ tasks, currentHumanStep, currentRobotTask, executedRobotTasks, finishedTasks }) {
  const [groupNames, setGroupNames] = useState({});

  useEffect(() => {
    fetch("http://127.0.0.1:8000/get-task-dependencies")
      .then(r=>r.json())
      .then(d=>setGroupNames(d.group_names||{}))
      .catch(()=>{});
  }, []);

  if (!tasks || tasks.length === 0) return null;

  const humanFinished = (finishedTasks?.human_finished||[]).map(s=>s.trim().toLowerCase());
  const robotFinished = (finishedTasks?.robot_finished||[]).map(s=>s.trim().toLowerCase());
  const humanTaskIds  = tasks.filter(t=>t.assignedTo==="Human").map(t=>t.id);

  const getTaskClass = (task) => {
    if (task.assignedTo === "Human") {
      if (humanFinished.includes(task.name.trim().toLowerCase())) return "robot-done";
      const idx = humanTaskIds.indexOf(task.id);
      if (idx < currentHumanStep) return "robot-done";
      if (idx === currentHumanStep) return "current-task";
      return "future-task";
    }
    if (task.assignedTo === "Robot") {
      const name = task.name.trim().toLowerCase();
      const code = (task.RobotCode||"").trim().toLowerCase();
      const curR  = (currentRobotTask||"").trim().toLowerCase();
      const execd = (executedRobotTasks||[]).map(s=>s.trim().toLowerCase());
      if (curR && (curR===code||curR===name)) return "robot-current";
      if (execd.includes(code)||execd.includes(name)||robotFinished.includes(name)) return "robot-done";
      return "robot-future";
    }
    return "placeholder";
  };

  // Group tasks by GroupName, maintaining GROUP_ORDER
  const grouped = {};
  tasks.forEach(t => {
    const g = groupNames[t.name] || t.group_name || "Other";
    if (!grouped[g]) grouped[g] = [];
    grouped[g].push(t);
  });

  const orderedGroups = [
    ...GROUP_ORDER.filter(g => grouped[g]),
    ...Object.keys(grouped).filter(g => !GROUP_ORDER.includes(g))
  ];

  return (
    <div style={{
      display:"flex", gap:"6px", overflowX:"auto", overflowY:"visible",
      padding:"6px 8px 8px", alignItems:"stretch", minHeight:"100px"
    }}>
      {orderedGroups.map(groupName => {
        const groupTasks = grouped[groupName] || [];
        const humanTasks = groupTasks.filter(t => t.assignedTo==="Human");
        const robotTasks = groupTasks.filter(t => t.assignedTo==="Robot");
        const color = GROUP_COLORS[groupName] || "#5a7ef5";

        return (
          <div key={groupName} style={{
            display:"flex", flexDirection:"column",
            border:`1px solid ${color}22`,
            borderRadius:"6px", overflow:"hidden",
            minWidth:`${Math.max(groupTasks.length*52+8, 80)}px`,
            flexShrink:0
          }}>
            {/* Group header */}
            <div style={{
              background:color, color:"white",
              fontSize:"9px", fontWeight:700,
              textAlign:"center", padding:"3px 4px",
              letterSpacing:"0.05em", textTransform:"uppercase"
            }}>{groupName}</div>

            {/* Human row */}
            <div style={{display:"flex",alignItems:"center",gap:"3px",padding:"4px 4px 2px",background:"#fafbff",minHeight:"28px"}}>
              <span style={{fontSize:"8px",color:"#888",flexShrink:0,width:"14px"}}>👤</span>
              <div style={{display:"flex",gap:"3px",flexWrap:"nowrap"}}>
                {humanTasks.length > 0 ? humanTasks.map(t => (
                  <TaskChip key={t.id} task={t} cls={getTaskClass(t)} />
                )) : <div style={{width:"14px"}}/>}
              </div>
            </div>

            {/* Robot row */}
            <div style={{display:"flex",alignItems:"center",gap:"3px",padding:"2px 4px 4px",background:"#f8fffe",minHeight:"28px"}}>
              <span style={{fontSize:"8px",color:"#888",flexShrink:0,width:"14px"}}>🤖</span>
              <div style={{display:"flex",gap:"3px",flexWrap:"nowrap"}}>
                {robotTasks.length > 0 ? robotTasks.map(t => (
                  <TaskChip key={t.id} task={t} cls={getTaskClass(t)} />
                )) : <div style={{width:"14px"}}/>}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TaskChip({ task, cls }) {
  const screwColor = SCREW_COLORS[task.name];
  const isScrew = !!screwColor;

  const bgMap = {
    "current-task":  "#fdd835",
    "robot-done":    "#b0bec5",
    "robot-current": "#43c6ac",
    "robot-future":  "#e8f0fe",
    "future-task":   "#e8f0fe",
    "placeholder":   "transparent",
  };

  const bg = isScrew ? screwColor+"22" : (bgMap[cls] || "#e8f0fe");
  const border = isScrew ? `1.5px solid ${screwColor}` : "1px solid #dde3f0";
  const label = `T${task.id}`;

  return (
    <div title={task.name.replace(/_/g," ")} style={{
      display:"flex", alignItems:"center", gap:"3px",
      padding:"2px 5px", borderRadius:"4px",
      background:bg, border, fontSize:"8px", fontWeight:700,
      color:cls==="robot-done"?"white":cls==="robot-current"?"#04342C":"#1a1a2e",
      whiteSpace:"nowrap", minWidth:"28px", justifyContent:"center"
    }}>
      {isScrew && (
        <span style={{
          width:"8px",height:"8px",borderRadius:"50%",
          background:screwColor,display:"inline-block",flexShrink:0
        }}/>
      )}
      {label}
    </div>
  );
}

export default GraphicalTaskSequence;
