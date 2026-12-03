import React, { useState, useEffect, useRef, useCallback } from "react";
import "./AwarenessGame.css";

// How many seconds the participant has to answer each question.
// Set to 10 so there is time to look at both the photo and the physical table.
const QUESTION_TIME = 10;

// Maps each task name (lowercase with underscores) to the photo stored in /public/.
// When a question is asked about a piece, its photo is shown in the popup so the
// participant can compare the image with what they see on the physical assembly board.
const PIECE_IMAGES = {
  "hospital_base":        "/Hospital_base.jpg",
  "hospital_big_top":     "/Hospital_big top.jpg",
  "hospital_small_top":   "/Hospital_small top.jpg",
  "hospital_screws":      "/Hospital_screws.jpg",
  "bridge_triangle_roof": "/Bridge_big.jpg",
  "bridge_flat_roof":     "/Bridge_small.jpg",
  "bridge_rod_placement": "/Bridge_rod.jpg",
  "dovetail_buttom":      "/Dovetail_buttom.jpg",
  "dovetail_top":         "/Dovetail_top.jpg",
  "wheel_holder":         "/Wheel_holder.jpg",
  "wheel_holder_screws":  "/Wheel_holder_screws.jpg",
  "wheel":                "/Wheel.jpg",
  "wheel_screw":          "/Wheel_screw.jpg",
  "triangle":             "/Triangle.jpg",
  "snap_buttom":          "/Snap_buttom.jpg",
  "snap_middle":          "/Snap_middle.jpg",
  "snap_top":             "/Snap_top.jpg",
  "museum":               "/Museum.jpg",
  "inspection":           "/Inspection1.jpg",
};

// Converts a task name (any format) to the key used in PIECE_IMAGES.
function getPieceImage(taskName) {
  const key = taskName.toLowerCase()
    .replace(/\s+/g, "_")   // spaces → underscores
    .replace(/-/g,   "_");  // hyphens → underscores
  return PIECE_IMAGES[key] || null;
}

// Builds the list of questions for this game session.
// Each question asks about ONE robot-assigned task, and the correct answer
// is determined by comparing the task name against three live state sources:
//   - finishedRobotTasks  → tasks the robot has already completed ("yes, placed")
//   - currentRobotTask    → the task the robot is doing right now ("being placed")
//   - everything else     → tasks still in the robot's queue ("not yet")
// Up to 3 questions are selected randomly so the popup stays short.
function buildQuestions(currentRobotTask, finishedRobotTasks, tasks) {
  if (!tasks || tasks.length === 0) return [];

  // Ask about tasks assigned to Robot, OR in preview mode any flexible task
  const robotTasks = tasks.filter(t =>
    t.assignedTo === "Robot" || (!t.fixedToHuman && t.assignedTo !== "Human")
  );
  if (robotTasks.length === 0) return [];

  // Normalise the set of finished task names to lowercase for reliable comparison
  const done    = new Set((finishedRobotTasks || []).map(n => n.toLowerCase()));
  const current = currentRobotTask ? currentRobotTask.toLowerCase() : null;

  const questions = [];

  robotTasks.forEach(t => {
    const name = t.name.toLowerCase();

    // Determine the correct answer for this task:
    let correct, status;
    if (done.has(name)) {
      // The robot finished this task earlier in this scenario
      correct = "yes";
      status  = "already placed on the board";
    } else if (
      current &&
      (name.includes(current) || current.includes(name) ||
       current.replace(/_/g,"").includes(name.replace(/_/g,"")))
    ) {
      // The task name matches what the robot executor is currently running
      correct = "now";
      status  = "being placed by the robot right now";
    } else {
      // Task has not started yet — it is still in the robot's queue
      correct = "no";
      status  = "not yet placed — still in the queue";
    }

    questions.push({
      piece:  t.name.replace(/_/g, " "), // human-readable name shown in popup
      taskId: t.id,
      correct,
      status,
      image:  getPieceImage(t.name),     // photo path, or null if no image
    });
  });

  // Shuffle all questions randomly, then keep at most 3.
  // This means each robot task execution shows a different random subset,
  // so the participant cannot learn a fixed pattern across scenarios.
  return questions.sort(() => Math.random() - 0.5).slice(0, 3);
}

// ─────────────────────────────────────────────────────────────
// Main component
// ─────────────────────────────────────────────────────────────
function AwarenessGame({
  currentRobotTask,     // name of the task the robot is running right now
  finishedRobotTasks,   // list of task names the robot has already completed
  tasks,                // full task list (used to find robot-assigned tasks)
  humanNextTask,        // the human's next pending task (used to decide timing)
  taskDependencies,     // dependency graph (used to decide timing)
  onScoreUpdate,        // callback: called with +pts when participant answers correctly
  totalScore,           // cumulative score so far (shown in header)
  visible,              // master switch: false = never show
  inlineMode = false,   // true = render inline (no overlay), false = popup overlay
}) {
  // The three questions for this robot task execution, built once when the task starts
  const [questions, setQuestions]       = useState([]);
  // Which question we are currently showing (0, 1, or 2)
  const [qi, setQi]                     = useState(0);
  // Whether the current question has been answered (blocks further clicks)
  const [answered, setAnswered]         = useState(false);
  // The feedback message shown after answering {correct, text}
  const [feedback, setFeedback]         = useState(null);
  // Reset dismissed state whenever visible flips from false to true
  // This ensures the preview button always works after a previous skip
  useEffect(() => {
    if (visible && currentRobotTask) {
      setDismissed(false);
      setRoundDone(false);
    }
  }, [visible]); // only depends on visible — intentionally

  // Countdown timer for the current question (counts down from QUESTION_TIME to 0)
  const [timeLeft, setTimeLeft]         = useState(QUESTION_TIME);
  // Whether the participant pressed "skip" or the round ended
  const [dismissed, setDismissed]       = useState(false);
  // Points earned during this robot task's game session
  const [sessionScore, setSessionScore] = useState(0);
  // Whether all 3 questions have been shown (triggers "round complete" screen)
  const [roundDone, setRoundDone]       = useState(false);

  const timerRef = useRef(null); // holds the setInterval reference so we can clear it

  // ── Decide whether the robot's current task blocks the human's next task ────
  // If the robot IS doing a prerequisite for what the human needs to do next,
  // the human should stay focused and watch — do not show the game.
  // Example: human needs Hospital_screws next, which depends on Hospital_small_top.
  //          Robot is doing Hospital_small_top → robotBlocksHuman = true → no game.
  const robotBlocksHuman = React.useMemo(() => {
    if (!currentRobotTask || !humanNextTask || !taskDependencies) return false;
    const nextDeps = taskDependencies.dependencies?.[humanNextTask.name] || [];
    return nextDeps.some(dep =>
      dep.toLowerCase() === currentRobotTask.toLowerCase() ||
      dep.toLowerCase().replace(/_/g," ") === currentRobotTask.toLowerCase().replace(/_/g," ")
    );
  }, [currentRobotTask, humanNextTask, taskDependencies]);

  // ── Rebuild questions whenever the robot starts a new task ───────────────────
  useEffect(() => {
    if (!visible || !currentRobotTask) return;

    // If robot is doing something the human depends on, suppress the game
    if (robotBlocksHuman) { setDismissed(true); return; }

    // Fresh session: reset all state for this robot task
    setDismissed(false);
    setRoundDone(false);
    setSessionScore(0);
    const qs = buildQuestions(currentRobotTask, finishedRobotTasks, tasks);
    if (qs.length === 0) { setDismissed(true); return; }
    setQuestions(qs);
    setQi(0);
    setAnswered(false);
    setFeedback(null);
    setTimeLeft(QUESTION_TIME);
  }, [currentRobotTask, visible, robotBlocksHuman]); // re-runs when preview toggled

  // ── Countdown timer for the current question ──────────────────────────────────
  // Runs every 100 ms. When it reaches zero, auto-submits as "time up" (no points).
  // IMPORTANT: questions are shown ONE AT A TIME. After each answer (or timeout),
  // there is a 1.6-second pause showing feedback, then the next question appears.
  // All three questions are NOT shown simultaneously — they appear sequentially.
  useEffect(() => {
    if (!visible || dismissed || roundDone || answered || questions.length === 0) return;
    timerRef.current = setInterval(() => {
      setTimeLeft(t => {
        if (t <= 0.1) {
          clearInterval(timerRef.current);
          handleTimeUp();  // trigger time-up handling
          return 0;
        }
        return +(t - 0.1).toFixed(1); // decrement by 0.1s, avoid floating-point drift
      });
    }, 100);
    return () => clearInterval(timerRef.current); // clean up when question changes
  }, [qi, answered, visible, dismissed, roundDone, questions.length]);

  // Called when the timer runs out before the participant answers
  const handleTimeUp = useCallback(() => {
    if (answered) return; // guard against double-trigger
    setAnswered(true);
    clearInterval(timerRef.current);
    setFeedback({ correct: false, text: "Time's up! +0 pts" });
    scheduleNext(); // move to next question after pause
  }, [answered]);

  // Advances to the next question after a 1.6-second feedback pause,
  // or ends the round if all questions have been shown.
  const scheduleNext = useCallback(() => {
    setTimeout(() => {
      setQi(prev => {
        const next = prev + 1;
        if (next >= questions.length) {
          setRoundDone(true); // all questions done → show "round complete"
          return prev;
        }
        // Reset state for the next question
        setAnswered(false);
        setFeedback(null);
        setTimeLeft(QUESTION_TIME);
        return next;
      });
    }, 1600); // 1.6s so participant can read the feedback
  }, [questions.length]);

  // Called when participant clicks one of the three answer buttons
  const handleAnswer = useCallback((choice) => {
    if (answered || !questions[qi]) return; // ignore clicks after answering
    setAnswered(true);
    clearInterval(timerRef.current);

    const q         = questions[qi];
    const isCorrect = choice === q.correct;
    const pts       = isCorrect ? 10 : 0; // +10 for correct, 0 for wrong

    if (pts > 0) {
      setSessionScore(s => s + pts);     // accumulate this session's score
      if (onScoreUpdate) onScoreUpdate(pts); // update the global score in App.js
    }

    setFeedback({
      correct: isCorrect,
      text: isCorrect
        ? `+10 pts — correct! ${q.status.charAt(0).toUpperCase() + q.status.slice(1)}.`
        : `+0 pts — it was "${q.correct === "yes" ? "Yes, placed" : q.correct === "now" ? "Being placed" : "Not yet"}"`,
    });

    scheduleNext();
  }, [answered, qi, questions, onScoreUpdate, scheduleNext]);

  // ── Render guards ────────────────────────────────────────────────────────────
  if (!visible || dismissed || questions.length === 0) return null;

  const q        = questions[qi] || questions[questions.length - 1];
  const timerPct = (timeLeft / QUESTION_TIME) * 100;
  const timerColor = timerPct > 50 ? "#5a7ef5" : timerPct > 25 ? "#ef6c00" : "#e53935";

  const content = (
    <div className={inlineMode ? "ag-inline" : "ag-overlay"}>
      <div className="ag-popup" style={inlineMode ? {width:"100%",maxWidth:"100%",borderRadius:0,border:"none",animation:"none"} : {}}>

        {/* Header bar: title + cumulative score */}
        <div className="ag-header">
          <div className="ag-header-left">
            <span className="ag-icon">👁</span>
            <span className="ag-title">Inspection check</span>
            <span className="ag-sub">while robot works</span>
          </div>
          <div className="ag-score-badge">{totalScore + sessionScore} pts</div>
        </div>

        <div className="ag-body">

          {/* Feedback line — shown immediately after answering, for 1.6s */}
          {feedback && (
            <div className={`ag-feedback ${feedback.correct ? "ag-fb-correct" : "ag-fb-wrong"}`}>
              {feedback.correct ? "✅" : "❌"} {feedback.text}
            </div>
          )}

          {/* Question text */}
          <div className="ag-question">Is this piece currently on the assembly board?</div>

          {/* Piece photo + name — the participant compares this to the physical table */}
          <div className="ag-piece-card">
            {q.image && (
              <img
                src={q.image}
                alt={q.piece}
                className="ag-piece-img"
                onError={e => { e.target.style.display = "none"; }}
              />
            )}
            <div className="ag-piece-name">
              <span className="ag-piece-dot" />
              {q.piece}
            </div>
          </div>

          <div className="ag-hint">
            Look at the physical table — compare it to the picture above.
          </div>

          {/* Three answer buttons — ONE question shown at a time */}
          <div className="ag-answers">
            <button
              className={`ag-btn ag-btn-yes
                ${answered && q.correct === "yes"  ? "ag-correct" : ""}
                ${answered && q.correct !== "yes"  ? "ag-dim"     : ""}`}
              onClick={() => handleAnswer("yes")}
              disabled={answered}
            >
              <span className="ag-btn-icon">✅</span>
              <span className="ag-btn-label">Yes, placed</span>
              <span className="ag-btn-sub">already on board</span>
            </button>

            <button
              className={`ag-btn ag-btn-now
                ${answered && q.correct === "now"  ? "ag-correct" : ""}
                ${answered && q.correct !== "now"  ? "ag-dim"     : ""}`}
              onClick={() => handleAnswer("now")}
              disabled={answered}
            >
              <span className="ag-btn-icon">🔄</span>
              <span className="ag-btn-label">Being placed</span>
              <span className="ag-btn-sub">robot doing it now</span>
            </button>

            <button
              className={`ag-btn ag-btn-no
                ${answered && q.correct === "no"   ? "ag-correct" : ""}
                ${answered && q.correct !== "no"   ? "ag-dim"     : ""}`}
              onClick={() => handleAnswer("no")}
              disabled={answered}
            >
              <span className="ag-btn-icon">⏳</span>
              <span className="ag-btn-label">Not yet</span>
              <span className="ag-btn-sub">still in queue</span>
            </button>
          </div>

          {/* Footer: progress dots (Q1 of 3), countdown ring, skip button */}
          <div className="ag-footer">
            <div className="ag-dots">
              {questions.map((_, i) => (
                <div key={i} className={`ag-dot
                  ${i < qi ? "ag-dot-done" : i === qi ? "ag-dot-current" : ""}`}
                />
              ))}
            </div>

            {/* Circular countdown timer — turns orange then red as time runs out */}
            <div className="ag-timer">
              <svg width="22" height="22" viewBox="0 0 22 22">
                <circle cx="11" cy="11" r="9" fill="none"
                  stroke="#eaecf8" strokeWidth="2.5"/>
                <circle cx="11" cy="11" r="9" fill="none"
                  stroke={timerColor} strokeWidth="2.5"
                  strokeDasharray={`${56.5 * timerPct / 100} 56.5`}
                  transform="rotate(-90 11 11)"
                  style={{transition:"stroke-dasharray 0.1s linear, stroke 0.3s"}}/>
                <text x="11" y="15" textAnchor="middle" fontSize="8"
                  fontWeight="500" fill={timerColor}
                  fontFamily="var(--font-sans)">{Math.ceil(timeLeft)}</text>
              </svg>
              <span className="ag-timer-txt">sec</span>
            </div>

            <button className="ag-skip" onClick={() => setDismissed(true)}>
              skip game
            </button>
          </div>

          {/* Round complete screen — shown after all 3 questions answered */}
          {roundDone && (
            <div className="ag-complete">
              <div className="ag-complete-title">Round complete!</div>
              <div className="ag-complete-pts">+{sessionScore} pts this round</div>
              <button className="ag-done-btn" onClick={() => setDismissed(true)}>
                Continue experiment
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
  return content;
}

export default AwarenessGame;
