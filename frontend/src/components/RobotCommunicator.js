import React from "react";
import "./RobotCommunicator.css";

const RobotCommunicator = ({ message, robotExecutionMessage, currentRobotTaskImage, robotWaitingForHuman }) => {
  const isRobotInitialized = message && message.includes("Robot initialized");
  const isInitializing     = message && message.includes("Initializing robot");

  return (
    <div className="robot-communicator">
      <div className="robot-content-box">
        <h3>🤖 Robot Communicator</h3>

        {/* ── Waiting for human — mirrors HumanInstruction blocked screen ── */}
        {robotWaitingForHuman ? (
          <div className="dependency-wait" style={{margin:"0.5vw 0"}}>
            <div className="dependency-wait-icon">👤</div>
            <div className="dependency-wait-title">Waiting for the human…</div>
            <div className="dependency-wait-msg">
              Robot is ready but waiting for the human operator to complete:
              <strong> {robotWaitingForHuman.replace(/_/g," ")}</strong>
            </div>
            <div className="dependency-wait-hint">
              Robot will start its next task automatically once that step is done.
            </div>
          </div>
        ) : (
          <div className={`message-container ${isRobotInitialized?"robot-initialized":""} ${isInitializing?"robot-initializing":""} ${!message?"no-message":""}`}>
            <p>{message || "Dependency messages will be shown here"}</p>
          </div>
        )}

        <div className="robot-image">
          {currentRobotTaskImage
            ? <img src={`/${currentRobotTaskImage}`} alt="Current Robot Task" />
            : <img src="/UR3e.png" alt="UR3e Robot" />
          }
        </div>

        <div className="robot-execution-status">
          <p>{robotExecutionMessage || "Robot idle."}</p>
        </div>
      </div>
    </div>
  );
};

export default RobotCommunicator;
