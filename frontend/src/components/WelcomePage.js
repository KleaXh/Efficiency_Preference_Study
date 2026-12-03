import React from "react";
import "./WelcomePage.css";

function WelcomePage({ onNext, participantId }) {
  return (
    <div className="welcome-root">
      <div className="welcome-card">

        <div className="welcome-header">
          <div className="welcome-logo">🤖</div>
          <h1 className="welcome-title">Human-Robot Collaboration Study</h1>
          <p className="welcome-subtitle">
            You'll work with a UR10 robot arm on physical assembly tasks.
          </p>
        </div>

        <div className="welcome-divider"/>

        <div className="welcome-steps">

          <div className="welcome-step">
            <span className="step-number">1</span>
            <span className="step-icon">🎓</span>
            <div className="step-body">
              <p className="step-title">Training</p>
              <p className="step-desc">
                Three practice runs: human-only, robot-only, and shared. No scores, no pressure.
              </p>
            </div>
          </div>

          <div className="welcome-step">
            <span className="step-number">2</span>
            <span className="step-icon">⭐</span>
            <div className="step-body">
              <p className="step-title">Score your preferences</p>
              <p className="step-desc">
                Rate <strong>18 tasks</strong> from <strong>0</strong> (robot does it) to <strong>8</strong> (you do it).
                Each value used <strong>twice</strong>.
              </p>
            </div>
          </div>

          <div className="welcome-step">
            <span className="step-number">3</span>
            <span className="step-icon">🔬</span>
            <div className="step-body">
              <p className="step-title">Run 4 scenarios</p>
              <p className="step-desc">
                4 allocation methods, order randomised. Short questionnaire after each.
              </p>
            </div>
          </div>

        </div>

        <div className="welcome-divider"/>

        <p className="welcome-pid">
          ⏱ ~60–90 min &nbsp;·&nbsp; Ask the researcher anytime.
        </p>

        <button className="welcome-btn" onClick={onNext}>
          Begin Training →
        </button>

      </div>
    </div>
  );
}

export default WelcomePage;
