import React from "react";
import "./HumanInstruction.css";


function HumanInstruction({
  instruction, image, image2, nextStep, prevStep,
  finished, restart, isLast,
  currentTask, currentStep, totalTasks,
  isBlocked, blockedMessage,
  startPressed, robotInitialized,
  completedTaskNames = [],
  completedTaskAssignments = {},
  onInspectionConfirmed,
  hasPendingInspection = false,
}) {
  // Inspection is managed by App.js — popup renders above this component.
  // Next button is blocked when App passes hasPendingInspection=true.
  const hasUnconfirmedInspection = !!hasPendingInspection;
  const isNextBlocked = isBlocked || !startPressed || !robotInitialized || hasUnconfirmedInspection;

  // ── Waiting state: blocked by robot dependency ─────────────────
  // Hidden whenever the current task is blocked, regardless of whether the
  // scenario has been started yet — the task and its description must never
  // be shown for a task the human can't actually do right now.
  if (isBlocked) {
    const msg = !robotInitialized
      ? "Waiting for robot to initialize."
      : !startPressed
      ? "Press Start to begin."
      : (blockedMessage || "Robot is finishing a required task.");
    return (
      <div className="instruction-panel">
        <div className="dependency-wait">
          <div className="dependency-wait-icon">🤖</div>
          <div className="dependency-wait-title">Waiting for the robot…</div>
          <div className="dependency-wait-msg">{msg}</div>
          <div className="dependency-wait-hint">
            Your task will appear here shortly.
          </div>
          <div className="dependency-wait-spinner"/>
        </div>
      </div>
    );
  }

  return (
    <div className="instruction-panel">



      {finished ? (
        <div className="completion-message">
          <span style={{fontSize:"2vw"}}>✅</span>
          <h2>All done!</h2>
          <p style={{fontSize:"0.72vw",color:"#888"}}>Wait for the robot, then click Next.</p>
        </div>
      ) : instruction ? (
        <div style={{display:"flex",flex:1,minHeight:0,overflow:"hidden"}}>

          {/* Left: text + buttons */}
          <div className="instruction-text">
            <h4 style={{margin:"0 0 0.2vw 0"}}>👤 Your Task</h4>
            {(() => {
              // Instruction text is formatted as "Piece Name\nInstruction body"
              // (Section: tasks.xlsx). The piece name IS the header here —
              // show it bold immediately above the instruction body, with no
              // other text between them.
              const raw = instruction || "";
              const firstNewline = raw.indexOf("\n");
              const pieceName = firstNewline >= 0 ? raw.slice(0, firstNewline).trim() : null;
              const body = firstNewline >= 0 ? raw.slice(firstNewline + 1).trim() : raw;

              const parts = body
                .split(/\n\s*\n/)
                .map(s => s.trim())
                .filter(Boolean);

              return (
                <>
                  {pieceName && (
                    <p className="instruction-piece-name" style={{fontWeight:700,fontSize:"1.05em",margin:"0 0 0.15vw 0",flex:"0 0 auto"}}>
                      {pieceName}
                    </p>
                  )}
                  {parts.length > 1 ? (
                    <ul className="instruction-bullets" style={{marginTop:0}}>
                      {parts.map((part, i) => <li key={i}>{part}</li>)}
                    </ul>
                  ) : (
                    <p style={{marginTop:0}}>{body}</p>
                  )}
                </>
              );
            })()}

            {/* Status messages */}

            {!startPressed && !isBlocked && robotInitialized && (
              <div className="blocked-message" style={{borderColor:"#A8C4F5",background:"#EAF1FF",color:"#1A56A0"}}>
                <span className="blocked-icon">⏸️</span>
                <span className="blocked-text">Press Start to begin</span>
              </div>
            )}
            {!robotInitialized && !isBlocked && (
              <div className="blocked-message" style={{borderColor:"#A8C4F5",background:"#EAF1FF",color:"#1A56A0"}}>
                <span className="blocked-icon">🤖</span>
                <span className="blocked-text">Waiting for robot to initialize</span>
              </div>
            )}

            <div className="button-group">
              <button className="btn-back" onClick={prevStep}>← Back</button>
              <button
                className={`btn-next${isNextBlocked ? " blocked-button" : ""}`}
                onClick={nextStep}
                disabled={isNextBlocked}
              >
                {isLast ? "Finish ✓" : "Next →"}
              </button>
            </div>
          </div>

          {/* Right: image(s) — second image (e.g. labeled reference photo
              for Final Inspection) shown stacked below the first, when present */}
          <div className="instruction-image" style={image2 ? {flexDirection:"column",gap:"0.5vw"} : undefined}>
            {image && <img src={image} alt="task illustration"/>}
            {image2 && <img src={image2} alt="reference illustration" style={image ? {maxHeight:"48%"} : undefined}/>}
          </div>

        </div>
      ) : (
        <div style={{display:"flex",alignItems:"center",justifyContent:"center",flex:1,color:"#aaa",fontSize:"0.8vw"}}>
          No tasks assigned.
        </div>
      )}
    </div>
  );
}

export default HumanInstruction;
