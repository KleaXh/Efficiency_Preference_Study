# TaskMind

Human-robot task allocation interface for assembly experiments.

## How to run

**Backend** — open a terminal in the backend folder:

```
pip install -r requirements.txt
.\venv\Scripts\activate
uvicorn main:app --reload
```

Check it in the browser: http://127.0.0.1:8000/

**Frontend** — open a second terminal in the frontend folder:

```
npm install
npm start
```

It will open in the browser: http://localhost:3000/

> Note: frontend requires Node 18.

## What gets created

When an experiment session is saved, the backend automatically creates a folder for each participant under `backend/participant_logs/`:

```
backend/participant_logs/
└── P001/
    ├── P001_scenario_A.xlsx
    ├── P001_scenario_B.xlsx
    ├── P001_scenario_C.xlsx
    └── P001_scenario_D.xlsx
```

Each file contains the task allocation, preference scores, and timing for that session.
