import React, { useState, useCallback } from "react";
import axios from "axios";
import WelcomePage from "./components/WelcomePage";
import ScoringPage from "./components/ScoringPage";
import App from "./App";

// ─────────────────────────────────────────────────────────────────
// FLOW:
//  0  WelcomePage (consent + intro)
//  1  Training explanation + T1/T2/T3 run inside App
//  2  Interlude: "Now the real experiment" briefing
//  3  Preference-understanding check-in (one short question)
//  4  ScoringPage (preference scoring)
//  5  Algorithm briefing + scenario order reveal
//  6  Experiment (App) — 4 scenarios A/B/C/D in random order
//  7  Thank you page
// ─────────────────────────────────────────────────────────────────

const SCENARIO_ORDERS = [
  ["A","B","C","D"], ["B","C","D","A"], ["C","D","A","B"], ["D","A","B","C"],
  ["A","C","B","D"], ["B","D","A","C"], ["C","A","D","B"], ["D","B","C","A"],
  ["A","D","B","C"], ["B","A","C","D"], ["C","B","D","A"], ["D","C","A","B"],
  ["A","B","D","C"], ["B","C","A","D"], ["C","D","B","A"], ["D","A","C","B"],
  ["A","C","D","B"], ["B","D","C","A"], ["C","A","B","D"], ["D","B","A","C"],
  ["A","D","C","B"], ["B","A","D","C"], ["C","B","A","D"], ["D","C","B","A"],
];

function generateScenarioOrder(participantNum) {
  return SCENARIO_ORDERS[(participantNum - 1) % SCENARIO_ORDERS.length];
}

// ── Shared button style ──────────────────────────────────────────
const BTN = {
  primary: {
    padding:"0.7rem 2.2rem", fontSize:"0.95rem", fontWeight:600,
    background:"linear-gradient(135deg,#1D9E75,#0C447C)", color:"white",
    border:"none", borderRadius:"30px", cursor:"pointer",
  },
  secondary: {
    padding:"0.55rem 1.6rem", fontSize:"0.88rem", fontWeight:500,
    background:"transparent", color:"#0C447C",
    border:"1.5px solid #0C447C", borderRadius:"30px", cursor:"pointer",
  },
};

const PAGE_WRAP = {
  minHeight:"100vh", display:"flex", alignItems:"center", justifyContent:"center",
  background:"linear-gradient(145deg,#EEF4FF 0%,#F0FBF6 60%,#FFFBEC 100%)",
  padding:"clamp(16px,3vw,40px)", boxSizing:"border-box",
};

const CARD = {
  maxWidth:"min(680px,92vw)", width:"100%", background:"white",
  borderRadius:"clamp(12px,1.5vw,20px)",
  padding:"clamp(24px,3.5vw,48px) clamp(22px,4vw,52px)",
  boxShadow:"0 4px 32px rgba(12,68,124,0.10),0 1px 4px rgba(0,0,0,0.05)",
  display:"flex", flexDirection:"column", gap:"clamp(10px,1.1vw,16px)",
};

// ── Interlude page component ─────────────────────────────────────
function IntroCard({ title, children, onNext, onBack, nextLabel="Next →", backLabel=null }) {
  const btnBase = {
    padding:"clamp(9px,0.85vw,13px) clamp(16px,1.6vw,26px)",
    fontSize:"clamp(12px,0.88vw,14px)", fontWeight:700,
    borderRadius:"clamp(6px,1vw,12px)", cursor:"pointer",
    transition:"all 0.18s", border:"none", lineHeight:1.3,
  };
  return (
    <div style={PAGE_WRAP}>
      <div style={CARD}>
        <h1 style={{fontSize:"clamp(18px,1.8vw,24px)",fontWeight:800,color:"#0C447C",margin:0,letterSpacing:"-0.01em"}}>{title}</h1>
        <div style={{height:"2px",background:"linear-gradient(90deg,#5a7ef5,#1D9E75)",borderRadius:"2px",opacity:0.4,flexShrink:0}}/>
        <div style={{display:"flex",flexDirection:"column",gap:"clamp(8px,0.85vw,13px)"}}>
          {children}
        </div>
        <div style={{display:"flex",gap:"0.6rem",justifyContent:"flex-end",marginTop:"clamp(4px,0.6vw,10px)",flexWrap:"wrap"}}>
          {backLabel && (
            <button style={{...btnBase,background:"#F0F4FF",color:"#5a7ef5",border:"1.5px solid #C8D8FF"}}
              onClick={onBack}
              onMouseOver={e=>e.currentTarget.style.opacity="0.82"}
              onMouseOut={e=>e.currentTarget.style.opacity="1"}>
              {backLabel}
            </button>
          )}
          <button style={{...btnBase,background:"linear-gradient(135deg,#5a7ef5,#0C447C)",color:"white",boxShadow:"0 3px 12px rgba(12,68,124,0.25)"}}
            onClick={onNext}
            onMouseOver={e=>{e.currentTarget.style.transform="translateY(-1px)";e.currentTarget.style.boxShadow="0 5px 16px rgba(12,68,124,0.32)"}}
            onMouseOut={e=>{e.currentTarget.style.transform="none";e.currentTarget.style.boxShadow="0 3px 12px rgba(12,68,124,0.25)"}}>
            {nextLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

const P = ({children, style={}}) => (
  <p style={{fontSize:"clamp(12px,0.9vw,14px)",lineHeight:1.72,color:"#444",margin:0,...style}}>{children}</p>
);
const InfoBox = ({children,color="#EAF3DE",border="#97C459"}) => (
  <div style={{background:color,borderRadius:"clamp(8px,1vw,12px)",padding:"clamp(10px,1vw,16px) clamp(12px,1.2vw,18px)",border:`1.5px solid ${border}`}}>
    {children}
  </div>
);
const Bullet = ({children, icon="✦"}) => (
  <div style={{display:"flex",gap:"clamp(8px,0.7vw,12px)",alignItems:"flex-start",
    background:"#F7FAFF",borderRadius:"clamp(6px,0.8vw,10px)",
    padding:"clamp(8px,0.8vw,11px) clamp(10px,1vw,15px)",
    border:"1px solid #E5EEFF"}}>
    <span style={{color:"#5a7ef5",fontWeight:700,fontSize:"clamp(11px,0.85vw,13px)",marginTop:"1px",flexShrink:0}}>{icon}</span>
    <p style={{fontSize:"clamp(11px,0.86vw,13px)",lineHeight:1.65,color:"#444",margin:0}}>{children}</p>
  </div>
);

// ── One-question preference check-in (after training, before scoring) ──
// Purpose: capture, in the participant's own words, what "preference" meant
// to them going into the scoring step — a factor they weighed, something
// specific they thought about, or simply liked/disliked. Answers are stored
// in a separate "Preference_Understanding" sheet in the master log, not
// mixed with the numeric scenario data.
const CHECKIN_OPTIONS = [
  { id:"like_dislike", label:"Whether I liked or disliked the task" },
  { id:"ease_comfort", label:"How easy, safe, or comfortable it felt" },
  { id:"mix",          label:"A mix of liking it and other factors" },
  { id:"other",        label:"Something else" },
];

function PreferenceCheckIn({ participantId, onBack, onSubmit }) {
  const [selected, setSelected] = useState(null);
  const [explanation, setExplanation] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const canSubmit = !!selected && !submitting;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    const categoryLabel = CHECKIN_OPTIONS.find(o => o.id === selected)?.label || selected;
    await onSubmit({ category: categoryLabel, explanation: explanation.trim() });
    // onSubmit navigates away — no need to reset submitting state here.
  };

  return (
    <div style={PAGE_WRAP}>
      <div style={CARD}>
        <h1 style={{fontSize:"clamp(18px,1.7vw,24px)",fontWeight:800,color:"#0C447C",margin:0}}>
          Quick question
        </h1>
        <div style={{width:"48px",height:"3px",background:"linear-gradient(90deg,#5a7ef5,#1D9E75)",borderRadius:"2px"}}/>
        <P style={{fontWeight:600,color:"#0C447C"}}>
          When scoring tasks by preference, which feels closest?
        </P>

        <div style={{display:"flex",flexDirection:"column",gap:"clamp(6px,0.6vw,10px)"}}>
          {CHECKIN_OPTIONS.map(opt=>(
            <label key={opt.id} style={{
              display:"flex",alignItems:"center",gap:"clamp(8px,0.8vw,12px)",cursor:"pointer",
              background:selected===opt.id?"#EAF1FF":"#F7FAFF",
              border:selected===opt.id?"1.5px solid #5a7ef5":"1px solid #E5EEFF",
              borderRadius:"clamp(6px,0.8vw,10px)",
              padding:"clamp(8px,0.8vw,12px) clamp(10px,1vw,15px)",
              transition:"all 0.12s",
            }}>
              <input
                type="radio" name="pref-checkin" value={opt.id}
                checked={selected===opt.id}
                onChange={()=>setSelected(opt.id)}
                style={{flexShrink:0,width:"14px",height:"14px",accentColor:"#5a7ef5"}}
              />
              <span style={{fontSize:"clamp(11px,0.86vw,13px)",lineHeight:1.6,color:"#333"}}>{opt.label}</span>
            </label>
          ))}
        </div>

        <div style={{display:"flex",flexDirection:"column",gap:"clamp(4px,0.5vw,6px)"}}>
          <label style={{fontSize:"clamp(11px,0.82vw,13px)",fontWeight:600,color:"#0C447C"}}>
            More detail? <span style={{fontWeight:400,color:"#999"}}>(optional)</span>
          </label>
          <textarea
            value={explanation}
            onChange={e=>setExplanation(e.target.value)}
            placeholder="Optional..."
            rows={3}
            style={{
              fontFamily:"inherit",fontSize:"clamp(11px,0.85vw,13px)",lineHeight:1.6,
              padding:"clamp(8px,0.8vw,12px)",borderRadius:"clamp(6px,0.8vw,10px)",
              border:"1px solid #E5EEFF",resize:"vertical",color:"#333",
            }}
          />
        </div>

        <P style={{fontSize:"clamp(10px,0.78vw,12px)",color:"#999",marginTop:"0.2rem"}}>
          Participant: <strong style={{color:"#0C447C"}}>{participantId}</strong>
        </P>

        <div style={{display:"flex",justifyContent:"space-between",marginTop:"clamp(6px,0.8vw,10px)"}}>
          <button style={BTN.secondary} onClick={onBack} disabled={submitting}>← Back</button>
          <button
            style={{...BTN.primary, opacity:canSubmit?1:0.5, cursor:canSubmit?"pointer":"not-allowed"}}
            onClick={handleSubmit}
            disabled={!canSubmit}
          >
            {submitting?"...":"Submit →"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
function AppRouter() {
  const [page,           setPage]           = useState(0);
  const [taskScores,     setTaskScores]     = useState({});
  const [participantId,  setParticipantId]  = useState(null);
  const [participantNum, setParticipantNum] = useState(1);
  const [scenarioOrder,  setScenarioOrder]  = useState(["A","B","C","D"]);
  const [trainingsMode,  setTrainingsMode]  = useState(true); // true while doing T1/T2/T3


  const go = (p) => setPage(p);

  // Start a session under its REAL P00N ID from the very beginning — the
  // researcher needs this exact ID to write on paper questionnaires
  // throughout the session, so it must not be a placeholder that changes
  // later. The ID is PEEKED (read-only, does not touch the real counter)
  // rather than claimed outright — the counter is only actually advanced
  // in confirmCompletion(), when the participant reaches the Thank You page
  // having genuinely finished everything. Every file (Order, Training,
  // A/B/C/D, Summary) is written under this same P00N name from the start;
  // nothing is ever renamed.
  //
  // Persisted to localStorage immediately so that an accidental page reload
  // mid-session resumes the SAME ID instead of peeking a new one — without
  // this, every reload previously generated a fresh ID and orphaned
  // whatever had already been logged under the old one.
  const SESSION_KEY = "taskmind_active_session";

  const claimId = useCallback(async () => {
    // Reload/resume case: an unfinished session already exists — but first
    // verify the backend still actually has this participant's folder
    // (it won't, if the backend was reset between test runs — see
    // reset_for_experiment.py — and blindly resuming a stale ID here would
    // otherwise silently start a fresh, empty session under the wrong,
    // no-longer-valid number instead of correctly peeking P001 again).
    try {
      const saved = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
      if (saved && saved.participantId && saved.participantNum && saved.order) {
        const check = await axios.get(
          `http://127.0.0.1:8000/participant-session-valid/${saved.participantId}`
        );
        if (check.data.exists) {
          setParticipantId(saved.participantId);
          setParticipantNum(saved.participantNum);
          setScenarioOrder(saved.order);
          return saved.participantId;
        }
        // Stale — backend was reset since this was saved. Discard it and
        // fall through to peek a fresh ID below.
        localStorage.removeItem(SESSION_KEY);
      }
    } catch {}

    // Fresh session: peek the real next ID and use it from the start.
    try {
      const peek = await axios.get("http://127.0.0.1:8000/peek-next-participant-id");
      const num = peek.data.next_number;
      const pid = peek.data.participantId; // e.g. "P003" — the REAL id, used throughout
      const order = generateScenarioOrder(num);
      setParticipantId(pid);
      setParticipantNum(num);
      setScenarioOrder(order);
      try {
        localStorage.setItem(SESSION_KEY, JSON.stringify({ participantId: pid, participantNum: num, order }));
      } catch {}
      // Record the order right away — participant_logs/P003/P003_Order.xlsx
      axios.post("http://127.0.0.1:8000/log-scenario-order", {
        participantId: pid,
        order,
      }).catch(e => console.warn("log-scenario-order failed:", e));
      return pid;
    } catch {
      const fallback = `P_${Date.now()}`;
      setParticipantId(fallback);
      return fallback;
    }
  }, []);

  // Called ONLY when the participant reaches the final Thank You page —
  // i.e. only after they have genuinely completed training, scoring, and
  // all 4 scenarios. This is the ONE moment the real counter is advanced,
  // permanently committing this participant's number so it is never
  // re-issued. No files are touched or renamed here — they were already
  // correctly named from the start. If a session never reaches this point,
  // the counter never advances, and a later fresh attempt is correctly
  // offered the same number again.
  const confirmCompletion = useCallback(async (pid) => {
    try {
      await axios.post("http://127.0.0.1:8000/confirm-participant-completion", {
        participantId: pid,
      });
    } catch (e) {
      console.warn("confirm-participant-completion failed:", e);
    }
    // This participant's session is over either way — clear the saved
    // session so the NEXT "Begin Training" click peeks a fresh ID rather
    // than resuming this now-finished one.
    try { localStorage.removeItem(SESSION_KEY); } catch {}
    return pid;
  }, []);

  const handleScoringComplete = (scores) => {
    setTaskScores(scores);

    // ── Log all preference scores once to backend at scoring completion ──────
    // This creates a permanent record of what scores were given to which tasks
    // before any algorithm runs, independent of scenario logs.
    try {
      // POST to dedicated scores endpoint — creates a clean Scores sheet
      const scorePid = participantId || "NOID";
      console.log("📊 Logging scores for", scorePid, "—", Object.keys(scores).length, "tasks scored");
      fetch("http://127.0.0.1:8000/log-scores", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({
          participantId: scorePid,
          scores,  // {taskId: score_1_to_8}
        }),
      });
    } catch(e) { console.warn("Score log failed:", e); }

    go(5); // → algorithm briefing
  };

  // Records the one-question preference check-in, then continues to scoring.
  const handlePreferenceCheckIn = async ({ category, explanation }) => {
    try {
      await axios.post("http://127.0.0.1:8000/log-preference-survey", {
        participantId: participantId || "NOID",
        category,
        explanation,
      });
    } catch (e) {
      console.warn("log-preference-survey failed:", e);
    }
    go(4); // → scoring
  };

  const handleAllScenariosComplete = async () => {
    // Participant has genuinely finished everything (training, scoring, all
    // 4 scenarios) — THIS is the point where the real participant number is
    // permanently committed (counter advances). Files were already written
    // under this exact P00N name from the very start — nothing to rename.
    await confirmCompletion(participantId);
    // Generate the participant summary metrics file
    try {
      await axios.post("http://127.0.0.1:8000/generate-summary-metrics", {
        participantId,
      });
      console.log("Summary metrics generated for", participantId);
    } catch (e) {
      console.warn("Could not generate summary metrics:", e);
    }
    go(7); // → thank you
  };

  const handleNewParticipant = () => {
    // Full reset — new participant gets fresh state
    // The key={participantId} on <App> ensures React remounts App completely
    // wiping completedScenarios, robot state, execution time, etc.
    setPage(0);
    setTaskScores({});
    setParticipantId(null);
    setParticipantNum(prev => prev + 1); // increment so next claimId gets next number
    setScenarioOrder(["A","B","C","D"]);
    setTrainingsMode(true);
    // Clear any stale localStorage keys — including a leftover unfinished
    // session, so the next "Begin Training" click always peeks fresh rather
    // than accidentally resuming a previous (now abandoned) participant.
    try {
      localStorage.removeItem("taskmind_draft_scores_v3");
      localStorage.removeItem(SESSION_KEY);
    } catch {}
  };

  // ── 0: Welcome ─────────────────────────────────────────────────
  if (page === 0) return (
    <WelcomePage onNext={async () => {
      await claimId();
      go(1);
    }}/>
  );

  // ── 1: Training runs (T1/T2/T3) — full experiment UI, no scoring panel ──
  if (page === 1) return (
    <App
      key={`training-${participantId}`}
      taskScores={{}}
      participantId={participantId}
      trainingOnly={true}
      scenarioOrder={[]}
      onTrainingComplete={() => go(2)}
      onAllScenariosComplete={() => go(2)}
    />
  );

  // ── 2: Briefing before scoring ─────────────────────────────────
  if (page === 2) return (
    <IntroCard
      title="Training complete"
      onNext={() => go(3)}
      onBack={() => go(1)}
      backLabel="← Back to training"
      nextLabel="Continue →"
    >
      <P style={{fontWeight:600,color:"#0C447C"}}>Next: score your task preferences</P>
      <Bullet icon="📋">You'll see a diagram of all tasks and their dependencies.</Bullet>
      <Bullet icon="⭐">Score each flexible task <strong>0–8</strong>: <strong>0</strong> = robot does it, <strong>8</strong> = you do it.</Bullet>
      <Bullet icon="🔢">Each value <strong>0–8</strong> used <strong>twice</strong>.</Bullet>
      <Bullet icon="🔒">Some tasks are always yours (Bridge rod, Wheel, Wheel screw, Inspection).</Bullet>
      <P style={{fontSize:"clamp(11px,0.8vw,13px)",color:"#999",marginTop:"0.3rem"}}>
        Participant: <strong style={{color:"#0C447C"}}>{participantId}</strong>
      </P>
    </IntroCard>
  );

  // ── 3: Preference-understanding check-in (before scoring) ───────
  if (page === 3) return (
    <PreferenceCheckIn
      participantId={participantId}
      onBack={() => go(2)}
      onSubmit={handlePreferenceCheckIn}
    />
  );

  // ── 4: Scoring page ─────────────────────────────────────────────
  if (page === 4) return (
    <ScoringPage
      onComplete={handleScoringComplete}
      onBack={() => go(3)}
      participantId={participantId}
      showTimings={false}
    />
  );

  // ── 5: Experiment start + scenario order reveal ─────────────────
  if (page === 5) return (
    <IntroCard
      title="Your scenario order"
      onNext={() => go(6)}
      backLabel="← Back to scoring"
      onBack={() => go(4)}
      nextLabel="Start experiment →"
    >
      <InfoBox color="#EAF3DE" border="#97C459" textColor="#27500A">
        <div style={{fontSize:"clamp(12px,0.88vw,14px)",fontWeight:700,color:"#27500A",marginBottom:"clamp(8px,0.8vw,12px)"}}>
          🎲 Your scenario order for this session:
        </div>
        <div style={{display:"flex",gap:"clamp(6px,0.7vw,10px)",flexWrap:"wrap",justifyContent:"center"}}>
          {scenarioOrder.map((sc,i)=>(
            <div key={i} style={{
              background:"white",borderRadius:"clamp(8px,1vw,12px)",
              padding:"clamp(8px,0.9vw,14px) clamp(14px,1.4vw,22px)",
              textAlign:"center",border:"2px solid #0C447C",minWidth:"70px",
              boxShadow:"0 2px 8px rgba(12,68,124,0.10)",
            }}>
              <div style={{fontSize:"clamp(10px,0.7vw,12px)",color:"#999",marginBottom:"2px"}}>Run {i+1}</div>
              <div style={{fontSize:"clamp(20px,1.6vw,26px)",fontWeight:800,color:"#0C447C"}}>{sc}</div>
            </div>
          ))}
        </div>
      </InfoBox>

      <P style={{fontSize:"clamp(10px,0.78vw,12px)",color:"#999"}}>
        Participant: <strong style={{color:"#0C447C"}}>{participantId}</strong>
      </P>
    </IntroCard>
  );

  // ── 6: Experiment (4 scenarios) ─────────────────────────────────
  if (page === 6) return (
    <App
      key={`experiment-${participantId}`}
      taskScores={taskScores}
      participantId={participantId}
      trainingOnly={false}
      scenarioOrder={scenarioOrder}
      onAllScenariosComplete={handleAllScenariosComplete}

    />
  );

  // ── 7: Thank you ────────────────────────────────────────────────
  return (
    <div style={{...PAGE_WRAP, background:"linear-gradient(145deg,#0C447C 0%,#1D9E75 100%)"}}>
      <div style={{...CARD, textAlign:"center", alignItems:"center"}}>
        <div style={{fontSize:"clamp(40px,5vw,64px)",marginBottom:"0.3rem"}}>🎉</div>
        <h1 style={{fontSize:"clamp(20px,2vw,28px)",fontWeight:800,color:"#0C447C",margin:0}}>
          Thank you for participating!
        </h1>
        <div style={{width:"60px",height:"3px",background:"linear-gradient(90deg,#5a7ef5,#1D9E75)",borderRadius:"2px",margin:"0.2rem 0"}}/>
        <p style={{fontSize:"clamp(13px,0.95vw,15px)",color:"#555",lineHeight:1.75,margin:0}}>
          All 4 scenarios complete. Data saved automatically.
        </p>
        <div style={{background:"#EAF3DE",borderRadius:"10px",padding:"1.1rem 1.4rem",
          marginBottom:"1.4rem",textAlign:"left",border:"1px solid #97C459"}}>
          <p style={{fontWeight:600,color:"#27500A",fontSize:"0.95rem",margin:"0 0 0.4rem"}}>
            📋 Final questionnaire
          </p>
          <p style={{fontSize:"0.85rem",color:"#3B6D11",margin:0,lineHeight:1.65}}>
            The researcher will hand you a short interview now.
          </p>
        </div>
        <p style={{fontSize:"0.82rem",color:"#888",marginBottom:"1.4rem"}}>
          Participant ID: <strong>{participantId}</strong>
        </p>
        <button style={{...BTN.primary, fontSize:"1rem",padding:"0.75rem 2.5rem"}}
          onClick={handleNewParticipant}>
          → New Participant
        </button>
      </div>
    </div>
  );
}

export default AppRouter;
