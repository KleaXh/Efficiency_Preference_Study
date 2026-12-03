import React, { useState, useEffect } from "react";
import {
  DndContext, closestCenter,
  PointerSensor, useSensor, useSensors,
  TouchSensor, KeyboardSensor,
} from "@dnd-kit/core";
import {
  SortableContext, verticalListSortingStrategy,
  arrayMove, useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import "./TaskSequenceView.css";

// Human-readable display names — same "<Structure>: <part>" scheme as the
// scoring page's graph/sidebar, so a task looks identical everywhere it appears.
const TASK_DISPLAY_NAMES = {
  "Hospital_base":              "Hospital: Base",
  "Hospital_big_top":           "Hospital: Large roof",
  "Hospital_small_top":         "Hospital: Small roof",
  "Hospital_green_screw":       "Hospital: Large top — Green",
  "Hospital_orange_screw":      "Hospital: Small top — Orange",
  "Bridge_triangle_roof":       "Bridge: Triangle roof",
  "Bridge_flat_roof":           "Bridge: Flat roof",
  "Bridge_rod_placement":       "Bridge: Rod 🔒",
  "Dovetail_buttom":            "Dovetail: Bottom",
  "Dovetail_top":               "Dovetail: Top",
  "Wheel_holder":               "Wheel: Holder",
  "Wheel_holder_brown_screw":   "Wheel: Holder — Brown (left)",
  "Wheel_holder_blue_screw":    "Wheel: Holder — Blue (right)",
  "Wheel":                      "Wheel: Attach",
  "Wheel_screw":                "Wheel: Locking screw 🔒",
  "Triangle":                   "Triangle piece",
  "Snap_buttom":                "Snap: Bottom",
  "Snap_middle":                "Snap: Middle",
  "Snap_top":                   "Snap: Top",
  "Museum":                     "Museum piece",
  "Inspection":                 "Final inspection 🔒",
};

/* ── Single task card ── */
function SortableTask({ task, updateTaskRole, editable, isLastTask, taskScore, scenarioD }) {
  const assigned = task.assignedTo; // "Human" | "Robot" | "Unassigned"

  const colorClass =
    assigned === "Human"  ? "human"  :
    assigned === "Robot"  ? "robot"  : "unassigned";

  const handleToggle = (agent) => {
    if (!editable || task.fixedToHuman || isLastTask) return;
    updateTaskRole(task.id, agent, agent === "Robot" ? 8 : 1);
  };

  const isHuman = assigned === "Human";
  const isRobot = assigned === "Robot";

  // Card colours — strong, immediately readable
  const cardBg      = isHuman ? "#FFFDE7" : isRobot ? "#EAF1FF" : "#F8F8F8";
  const cardBorder  = isHuman ? "#F0C400" : isRobot ? "#4A8FD4" : "#CCC";
  const badgeBg     = isHuman ? "#D4A800" : isRobot ? "#2563EB" : "#999";
  const opIcon      = isHuman ? "👤" : isRobot ? "🤖" : "—";
  const opLabel     = isHuman ? "HUMAN" : isRobot ? "ROBOT" : "—";

  return (
    <div
      className={`task-card ${colorClass} ${isLastTask ? "last-task-card" : ""}`}
      style={{
        display: "flex",
        alignItems: "center",
        gap: "0.5vw",
        padding: "0.25vw 0.45vw",
        minHeight: "2.2vw",
        background: cardBg,
        border: `1.5px solid ${cardBorder}`,
        borderLeft: `5px solid ${cardBorder}`,
        borderRadius: "0.35vw",
        boxSizing: "border-box",
      }}
    >
      {/* ID badge — coloured to match operator */}
      <span style={{
        fontSize: "0.58vw", fontWeight: 800, flexShrink: 0,
        background: badgeBg, color: "white",
        borderRadius: "0.2vw", padding: "0.06vw 0.32vw",
        letterSpacing: "0.02em",
      }}>T{task.id}</span>

      {/* Task name */}
      <span style={{
        fontSize: "0.68vw", fontWeight: 600, flex: 1, color: "#111",
        overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
      }}>
        {TASK_DISPLAY_NAMES[task.name] || task.name.replace(/_/g, " ")}
        {task.fixedToHuman && (
          <span style={{ marginLeft: "0.2vw", fontSize: "0.6vw" }}>🔒</span>
        )}
        {task.screwColor && (
          <span style={{
            display: "inline-block", width: "0.75vw", height: "0.75vw",
            borderRadius: "50%", background: task.screwColor,
            border: "1.5px solid rgba(0,0,0,0.25)",
            marginLeft: "0.25vw", verticalAlign: "middle",
          }}/>
        )}
      </span>

      {/* Operator label — large and coloured */}
      {scenarioD && editable && !task.fixedToHuman && !isLastTask ? (
        <div className="assign-toggle" style={{ flexShrink: 0 }}>
          <button
            className={`assign-toggle-btn${isHuman ? " active-human" : ""}`}
            onClick={() => handleToggle("Human")}
            title="Assign to Human"
          >👤</button>
          <button
            className={`assign-toggle-btn${isRobot ? " active-robot" : ""}`}
            onClick={() => handleToggle("Robot")}
            title="Assign to Robot"
          >🤖</button>
        </div>
      ) : (
        <span style={{
          display: "flex", alignItems: "center", gap: "0.2vw",
          background: badgeBg, color: "white",
          borderRadius: "0.3vw", padding: "0.1vw 0.55vw",
          fontSize: "0.62vw", fontWeight: 800, flexShrink: 0,
          letterSpacing: "0.04em",
        }}>
          {opIcon} {opLabel}
        </span>
      )}

      {/* Score badge */}
      {taskScore !== undefined && (
        <span style={{
          fontSize: "0.62vw", fontWeight: 800, flexShrink: 0,
          background: "white", color: badgeBg,
          border: `1.5px solid ${badgeBg}`,
          borderRadius: "2vw", padding: "0.06vw 0.45vw",
          whiteSpace: "nowrap",
        }} title={`Preference score: ${taskScore}/8`}>
          ★{taskScore}
        </span>
      )}
    </div>
  );
}

/* ── Dependency group block ── */
function SortableDependencyGroup({ group, tasks, updateTaskRole, editable, groupNames, isLastTask, taskScores, scenarioD }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: `group-${group.join("-")}`, disabled: isLastTask });

  const style = { transform: CSS.Transform.toString(transform), transition };
  const groupTasks = tasks.filter(t => group.includes(t.name));
  const groupName  = groupTasks.length > 0 ? groupNames[groupTasks[0].name] || "" : "";

  return (
    <div
      ref={setNodeRef}
      className={`dependency-group-container ${isLastTask ? "last-task-fixed" : ""}`}
      {...(isLastTask ? {} : attributes)}
      {...(isLastTask ? {} : listeners)}
      style={style}
      data-dragging={isDragging}
    >
      {groupName && (
        <div className="dependency-group-header">
          <div className="dependency-group-label">{groupName}</div>
        </div>
      )}
      <div className="dependency-group-content">
        {groupTasks.map(task => (
          <SortableTask
            key={task.id}
            task={task}
            updateTaskRole={updateTaskRole}
            editable={editable}
            isLastTask={isLastTask}
            taskScore={taskScores ? taskScores[task.id] : undefined}
            scenarioD={scenarioD}
          />
        ))}
      </div>
    </div>
  );
}

/* ── Independent task block ── */
function SortableIndependentTask({ task, updateTaskRole, editable, groupNames, isLastTask, taskScores, scenarioD }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: `task-${task.id}`, disabled: isLastTask });

  const style = { transform: CSS.Transform.toString(transform), transition };
  const groupName = groupNames[task.name] || "";

  return (
    <div
      ref={setNodeRef}
      className={`independent-task-container ${isLastTask ? "last-task-fixed" : ""}`}
      {...(isLastTask ? {} : attributes)}
      {...(isLastTask ? {} : listeners)}
      style={style}
      data-dragging={isDragging}
    >
      {groupName && (
        <div className="dependency-group-header">
          <div className="dependency-group-label">{groupName}</div>
        </div>
      )}
      <div className="dependency-group-content">
        <SortableTask
          task={task}
          updateTaskRole={updateTaskRole}
          editable={editable}
          isLastTask={isLastTask}
          taskScore={taskScores ? taskScores[task.id] : undefined}
          scenarioD={scenarioD}
        />
      </div>
    </div>
  );
}

/* ── Main TaskSequenceView ── */
function TaskSequenceView({
  tasks, setTasks, updateTaskRole, editable,
  robotStarted, onOrderChange, savedBlockOrder,
  taskScores, selectedScenario,
}) {
  const scenarioD = selectedScenario === "D";

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor,   { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(KeyboardSensor)
  );

  const [allSortableItems, setAllSortableItems] = useState([]);
  const [groupNames, setGroupNames]             = useState({});

  /* Group dependent tasks */
  const groupDependentTasks = (tasks) => {
    const groups  = [];
    const visited = new Set();
    const findConnected = (name, group) => {
      if (visited.has(name)) return;
      visited.add(name);
      group.push(name);
      tasks.forEach(t => {
        if (t.dependencies && t.dependencies.includes(name)) findConnected(t.name, group);
      });
      const t = tasks.find(t => t.name === name);
      if (t && t.dependencies) t.dependencies.forEach(d => findConnected(d, group));
    };
    tasks.forEach(task => {
      if (!visited.has(task.name)) {
        const group = [];
        findConnected(task.name, group);
        if (group.length > 1) groups.push([...new Set(group)]);
      }
    });
    return groups;
  };

  const findBlockName = name => {
    const n = name.toLowerCase();
    if (n.includes("hospital"))  return "Hospital";
    if (n.includes("bridge"))    return "Bridge";
    if (n.includes("snap"))      return "Snap";
    if (n.includes("dovetail"))  return "Dovetail";
    if (n.includes("wheel"))     return "Wheel";
    if (n.includes("triangle"))  return "Triangle";
    if (n.includes("museum"))    return "Museum";
    if (n.includes("inspection"))return "Inspection";
    return name;
  };

  useEffect(() => {
    if (!tasks || tasks.length === 0) return;
    const fetchDeps = async () => {
      try {
        const res  = await fetch("http://127.0.0.1:8000/get-task-dependencies");
        const data = await res.json();
        const gNames = data.group_names || {};
        setGroupNames(gNames);

        // Group tasks by their GroupName from the backend (most reliable approach)
        // Tasks with the same GroupName form one block; tasks with no GroupName are independent
        const groupMap = {};   // groupLabel → [task, ...]
        const noGroup  = [];

        tasks.forEach(t => {
          const gName = gNames[t.name];
          if (gName) {
            if (!groupMap[gName]) groupMap[gName] = [];
            groupMap[gName].push(t);
          } else {
            noGroup.push(t);
          }
        });

        const blocks = [];

        // Groups with >1 task → type "group"; groups with 1 task → type "independent"
        Object.values(groupMap).forEach(groupTasks => {
          groupTasks.sort((a, b) =>
            tasks.findIndex(t => t.id === a.id) - tasks.findIndex(t => t.id === b.id)
          );
          blocks.push({
            type: groupTasks.length > 1 ? "group" : "independent",
            tasks: groupTasks,
            originalOrder: tasks.findIndex(t => t.id === groupTasks[0].id)
          });
        });

        // Tasks with no GroupName at all
        noGroup.forEach(t => blocks.push({
          type: "independent", tasks: [t],
          originalOrder: tasks.findIndex(x => x.id === t.id)
        }));

        // Sort blocks
        blocks.sort((a, b) => {
          if (savedBlockOrder && savedBlockOrder.length > 0) {
            const gn = data.group_names || {};
            const aName = gn[a.tasks[0].name] || findBlockName(a.tasks[0].name);
            const bName = gn[b.tasks[0].name] || findBlockName(b.tasks[0].name);
            const ai = savedBlockOrder.findIndex(s => s.toLowerCase() === aName.toLowerCase());
            const bi = savedBlockOrder.findIndex(s => s.toLowerCase() === bName.toLowerCase());
            if (ai !== -1 && bi !== -1) return ai - bi;
            if (ai !== -1) return -1;
            if (bi !== -1) return  1;
          }
          return a.originalOrder - b.originalOrder;
        });

        setAllSortableItems(blocks.length > 0 ? blocks :
          tasks.map((t, i) => ({ type: "independent", tasks: [t], originalOrder: i }))
        );
      } catch (e) {
        console.error("Failed to fetch dependencies:", e);
        setAllSortableItems(tasks.map((t, i) => ({
          type: "independent", tasks: [t], originalOrder: i
        })));
      }
    };
    fetchDeps();
  }, [tasks, savedBlockOrder]);

  const handleDragEnd = ({ active, over }) => {
    if (!editable || !over) return;
    let oldIndex = -1, newIndex = -1;
    allSortableItems.forEach((item, i) => {
      const id = item.type === "group"
        ? `group-${item.tasks.map(t => t.name).join("-")}`
        : `task-${item.tasks[0].id}`;
      if (id === active.id) oldIndex = i;
      if (id === over.id)   newIndex = i;
    });
    if (oldIndex === allSortableItems.length - 1) return;
    if (newIndex === allSortableItems.length - 1) return;
    if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return;

    const reordered = arrayMove(allSortableItems, oldIndex, newIndex);
    setAllSortableItems(reordered);
    const newOrder = reordered.flatMap(b => b.tasks);
    setTasks(newOrder);
    if (onOrderChange) {
      onOrderChange(newOrder, reordered.map(b => ({
        type: b.type,
        name: b.type === "group" ? groupNames[b.tasks[0].name] || b.tasks[0].name : b.tasks[0].name,
        tasks: b.tasks.map(t => t.name)
      })));
    }
  };

  const sortableIds = allSortableItems.map(item =>
    item.type === "group"
      ? `group-${item.tasks.map(t => t.name).join("-")}`
      : `task-${item.tasks[0].id}`
  );

  return (
    <div className="sequence-view">
      <h3>Task Allocation</h3>

      {editable && !scenarioD && (
        <p className="hint">⋮⋮ Drag to reorder — Inspection is fixed at the end</p>
      )}
      {scenarioD && editable && (
        <p className="hint">👤 / 🤖 — tap to assign each task to Human or Robot</p>
      )}
      {!editable && robotStarted && (
        <p className="hint-warn">Order locked — robot has started</p>
      )}
      {!editable && !robotStarted && (
        <p className="hint-warn">Apply a scenario to enable allocation</p>
      )}

      <div className="task-list-scroll">
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
            {allSortableItems.map((item, index) => {
              const isLastTask = index === allSortableItems.length - 1;
              return item.type === "group" ? (
                <SortableDependencyGroup
                  key={`group-${item.tasks.map(t => t.name).join("-")}`}
                  group={item.tasks.map(t => t.name)}
                  tasks={tasks}
                  updateTaskRole={updateTaskRole}
                  editable={editable}
                  groupNames={groupNames}
                  isLastTask={isLastTask}
                  taskScores={taskScores}
                  scenarioD={scenarioD}
                />
              ) : (
                <SortableIndependentTask
                  key={`task-${item.tasks[0].id}`}
                  task={item.tasks[0]}
                  updateTaskRole={updateTaskRole}
                  editable={editable}
                  groupNames={groupNames}
                  isLastTask={isLastTask}
                  taskScores={taskScores}
                  scenarioD={scenarioD}
                />
              );
            })}
          </SortableContext>
        </DndContext>
      </div>
    </div>
  );
}

export default TaskSequenceView;
