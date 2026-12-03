# TaskMind

HRC experiment platform for the thesis study on human-robot task allocation with a UR10 collaborative robot.

---

## Requirements

- Python 3.10+
- Node.js 18+
- UR10 robot on the same network (optional — see Offline mode below)

---

## Setup

### Backend

```bash
cd backend
python -m venv venv

# Windows
.\venv\Scripts\activate

# macOS / Linux
source venv/bin/activate

pip install -r requirements.txt
uvicorn main:app --reload
```

API runs at: `http://127.0.0.1:8000`

### Frontend

```bash
cd frontend
npm install
npm start
```

UI runs at: `http://localhost:3000`

---

## Running without the robot (offline / simulation mode)

Open `backend/main.py` and change line 18:

```python
ROBOT_CONNECTED = False
```

All robot endpoints return simulated responses. Task dependency enforcement, participant logging, and allocation saving work identically to the real experiment.

To simulate robot task completions manually, call:

```
POST http://127.0.0.1:8000/complete-robot-task?task_name=<TaskName>
```

---

## Robot connection

Two files hold the robot IP — update both if the address changes:

| File | Line | Variable | Port |
|---|---|---|---|
| `backend/urp_trigger.py` | 4 | `ROBOT_IP` | 29999 (Dashboard) |
| `backend/shared_robot_config.py` | 4 | `host` | 30002 (URScript) |

---

## File structure

```
backend/
  main.py                      # FastAPI server — dependency engine, logging, API
  tasks.xlsx                   # Task definitions with real measured times
  robot_executor.py            # Robot task queue and timing
  urp_trigger.py               # UR Dashboard socket commands
  shared_robot_config.py       # Robot IP, speed, gripper initialisation
  robotiq_gripper.py           # Gripper control
  requirements.txt             # Python dependencies
  URBasic/                     # UR robot Python library (urScript, RTDE)
  participant_logs/            # Per-participant scenario Excel files (P001–P009)
  TaskMind_Master_Log.xlsx     # Aggregated experiment log (all participants)
  All_Participants_Summary.xlsx
  Log.xlsx
  Participant_order.xlsx

frontend/
  src/                         # React components
  public/                      # Task instruction images (Used/, New/)

Bridge_flat_roof_extracted.urscript   # UR10 motion script example
```

---

## Task data

`backend/tasks.xlsx` contains 21 tasks with:

- `Time_Human` — real measured mean execution times from participants (P001–P009)
- `Time_Robot` — real median robot execution times
- `RobotCode` — robot program name, or `cannot` for human-only tasks
- `Dependency` — prerequisite tasks that must finish first
- Task type, complexity, instruction text, image filenames

Tasks fixed to human (cannot be allocated to robot): **Bridge_rod_placement**, **Wheel_screw**, **Inspection**.

---

## Participant logs

Each participant session produces files under `backend/participant_logs/PXXX/`:

- `PXXX_A/B/C/D.xlsx` — per-scenario task timing log
- `PXXX_Scores.xlsx` — NASA-TLX and preference scores
- `PXXX_Summary_Metrics.xlsx` — PSS, PV, makespan per scenario

Master log across all participants: `backend/TaskMind_Master_Log.xlsx`
