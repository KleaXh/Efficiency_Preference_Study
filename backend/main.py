from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
import pandas as pd
from urp_trigger import send_dashboard_command
from robot_executor import robot_executor
from fastapi import Request
from pydantic import BaseModel
from typing import List
from openpyxl import Workbook, load_workbook
import os
import time
import re
import json
from datetime import datetime
from fastapi import Body

# Set to False when not connected to the robot (for dev/testing)
ROBOT_CONNECTED = True
if not ROBOT_CONNECTED:
    print("⚠️ Robot is in SIMULATED mode — no real commands will be sent.")

# Global dependency management
class DependencyManager:
    def __init__(self):
        self.dependencies = {}
        self.robot_task_dependency = []  # Current robot task dependencies
        self.human_task_dependency = []  # Current human task dependencies
        self.robot_assigned_tasks = []   # Tasks assigned to robot
        self.human_assigned_tasks = []   # Tasks assigned to human
        self.all_finished_tasks = []     # All finished tasks
        self.load_dependencies()
    
    def load_dependencies(self):
        """Load all task dependencies from tasks.xlsx"""
        try:
            df = pd.read_excel(os.path.join(os.path.dirname(os.path.abspath(__file__)), "tasks.xlsx"))
            all_task_names = []
            for _, row in df.iterrows():
                task_name = str(row["TaskName"]).strip()
                robot_code = str(row["RobotCode"]).strip()
                dep = str(row.get("Dependency", "")).strip()
                all_task_names.append(task_name)

                if dep and dep.lower() != "nan":
                    self.dependencies[task_name] = [d.strip() for d in dep.split(",")]
                else:
                    self.dependencies[task_name] = []

            # Inspection is the final quality-check step. It must depend on
            # EVERY other task — regardless of what's (or isn't) listed in the
            # spreadsheet — so it can never be picked up until every human and
            # robot task has actually finished.
            if "Inspection" in self.dependencies:
                self.dependencies["Inspection"] = [t for t in all_task_names if t != "Inspection"]

            print("📎 Loaded all task dependencies:", self.dependencies)
        except Exception as e:
            print(f"❌ Failed to load dependencies: {e}")
            self.dependencies = {}
    
    def update_assigned_tasks(self, tasks):
        """Update robot and human assigned task lists after Start button"""
        self.robot_assigned_tasks = []
        self.human_assigned_tasks = []
        
        for task in tasks:
            if task.get("assignedTo") == "Robot":
                self.robot_assigned_tasks.append(task["name"])
            elif task.get("assignedTo") == "Human":
                self.human_assigned_tasks.append(task["name"])
        
        print(f"📋 Updated assigned tasks:")
        print(f"   Robot assigned tasks: {self.robot_assigned_tasks}")
        print(f"   Human assigned tasks: {self.human_assigned_tasks}")
    
    def set_human_task_dependencies(self, task_name):
        """Set dependencies for current human task"""
        deps = self.dependencies.get(task_name, [])
        self.human_task_dependency = deps
        print(f"👤 Set human task dependencies for '{task_name}': {self.human_task_dependency}")
    
    def set_robot_task_dependencies(self, task_name):
        """Set dependencies for current robot task"""
        deps = self.dependencies.get(task_name, [])
        self.robot_task_dependency = deps
        print(f"🤖 Set robot task dependencies for '{task_name}': {self.robot_task_dependency}")
    
    def check_human_dependencies(self, task_name):
        """Check if human task dependencies are met"""
        deps = self.dependencies.get(task_name, [])
        finished_lower = {n.strip().lower() for n in self.all_finished_tasks}
        unmet_deps = []

        for dep in deps:
            if dep.strip().lower() not in finished_lower:
                unmet_deps.append(dep)
                print(f"❌ Missing humanTask Dependency: '{dep}' for task '{task_name}'")

        if unmet_deps:
            return False, f"Please wait till robot execute these tasks: {', '.join(unmet_deps)}"
        else:
            return True, ""

    def check_robot_dependencies(self, task_name):
        """Check if robot task dependencies are met"""
        deps = self.dependencies.get(task_name, [])
        finished_lower = {n.strip().lower() for n in self.all_finished_tasks}
        unmet_deps = []

        for dep in deps:
            if dep.strip().lower() not in finished_lower:
                unmet_deps.append(dep)
                print(f"🤖 Missing robotTaskDependency: '{dep}' for task '{task_name}'")

        if unmet_deps:
            return False, f"I am waiting for my task dependencies, I will start after you execute: {', '.join(unmet_deps)}"
        else:
            return True, ""
    
    def add_to_all_finished_tasks(self, task_name):
        """Add task to all finished tasks list"""
        if task_name not in self.all_finished_tasks:
            self.all_finished_tasks.append(task_name)
            print(f"✅ Added '{task_name}' to all finished tasks")
        else:
            print(f"⚠️ Task '{task_name}' already in all finished tasks")
    
    def remove_from_human_assigned_tasks(self, task_name):
        """Remove task from human assigned tasks list"""
        if task_name in self.human_assigned_tasks:
            self.human_assigned_tasks.remove(task_name)
            print(f"✅ Removed '{task_name}' from human assigned tasks")
        else:
            print(f"⚠️ Task '{task_name}' not found in human assigned tasks")
    
    def remove_from_robot_assigned_tasks(self, task_name):
        """Remove task from robot assigned tasks list"""
        if task_name in self.robot_assigned_tasks:
            self.robot_assigned_tasks.remove(task_name)
            print(f"✅ Removed '{task_name}' from robot assigned tasks")
        else:
            print(f"⚠️ Task '{task_name}' not found in robot assigned tasks")
    
    def get_current_human_task(self):
        """
        Get the next task the human should do.

        Tasks are NOT strictly FIFO: if the task at the head of the queue is
        blocked on a dependency that hasn't finished yet (e.g. waiting on the
        robot), skip ahead to the first task further down the list whose
        dependencies are already satisfied — e.g. Museum, which has no
        dependency and can be done any time. This avoids the operator sitting
        idle when there's independent work available.

        BUG 1 FIX: Also skip tasks that are already in all_finished_tasks.
        Without this, a task that was completed but not yet removed from
        human_assigned_tasks (race between add_to_all_finished and
        remove_from_human_assigned) would be returned again, causing the
        frontend to show it a second time after it was already done.
        """
        finished_lower = {n.strip().lower() for n in self.all_finished_tasks}
        for name in self.human_assigned_tasks:
            # Skip already-finished tasks (race-condition guard)
            if name.strip().lower() in finished_lower:
                continue
            deps = self.dependencies.get(name, [])
            # Case-insensitive check so shuffle-reordered names never mismatch
            if all(d.strip().lower() in finished_lower for d in deps):
                return name
        # Fallback: first unfinished task even if blocked (so UI can show "waiting on X")
        for name in self.human_assigned_tasks:
            if name.strip().lower() not in finished_lower:
                return name
        return None

    def get_current_robot_task(self):
        """Get the next READY task from robot assigned tasks (see get_current_human_task)."""
        finished_lower = {n.strip().lower() for n in self.all_finished_tasks}
        for name in self.robot_assigned_tasks:
            deps = self.dependencies.get(name, [])
            # Case-insensitive check — consistent with get_current_human_task
            if all(d.strip().lower() in finished_lower for d in deps):
                return name
        return self.robot_assigned_tasks[0] if self.robot_assigned_tasks else None
    
    def reset(self):
        """Reset all lists"""
        self.robot_task_dependency = []
        self.human_task_dependency = []
        self.robot_assigned_tasks = []
        self.human_assigned_tasks = []
        self.all_finished_tasks = []
        print("🔄 Dependency manager reset - cleared all lists")

# Initialize dependency manager
dependency_manager = DependencyManager()

app = FastAPI()

# Allow frontend React access
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.get("/")
async def root():
    return {"message": "Robot backend is running!"}

@app.get("/tasks")
def get_tasks(optimizationMode: str = Query("no-optimization")):
    df = pd.read_excel(os.path.join(os.path.dirname(os.path.abspath(__file__)), "tasks.xlsx"))
    task_list = []
    for _, row in df.iterrows():
        task = {
            "TaskID": int(row["TaskID"]),
            "TaskName": row["TaskName"],
            "Instruction": row["Instruction"],
            "ImageName": row["ImageName"],
            "ImageName2": str(row.get("ImageName2","")).strip() if "ImageName2" in df.columns and str(row.get("ImageName2","")).strip() not in ("","nan","NaN") else None,
            "Time_Human": int(row["Time_Human"]) if str(row.get("Time_Human","")).strip() not in ("","nan","NaN") else None,
            "Time_Robot": int(row["Time_Robot"]) if str(row.get("Time_Robot","")).strip() not in ("","nan","NaN") else None,
            "Time_Human_Real": float(row["Time_Human_Real"]) if "Time_Human_Real" in df.columns and str(row.get("Time_Human_Real","")).strip() not in ("","nan","NaN") else None,
            "RobotCode": row["RobotCode"],
            "fixedToHuman": str(row["RobotCode"]).strip().lower() == "cannot" if "RobotCode" in df.columns else False,
            "screwColor":     str(row.get("ScrewColor","")).strip() if "ScrewColor" in df.columns else "",
            "group_name":     str(row.get("GroupName","")).strip() if "GroupName" in df.columns else "",
            "task_type":      str(row.get("Task_Type","")).strip() if "Task_Type" in df.columns else "",
            "task_complexity":int(row.get("Task_Complexity",1)) if "Task_Complexity" in df.columns and str(row.get("Task_Complexity","")).strip() not in ("","nan") else 1,
            "complexity_label":str(row.get("Task_Complexity_Label","")).strip() if "Task_Complexity_Label" in df.columns else "",
            "task_type":    str(row.get("TaskType","")).strip() if "TaskType" in df.columns else "",
            "complexity":   str(row.get("Complexity","")).strip() if "Complexity" in df.columns else "",
            "notes_rq3":    str(row.get("Notes_RQ3","")).strip() if "Notes_RQ3" in df.columns else "",
        }
        task_list.append(task)

    # Note: optimize_tasks function is not implemented
    tasks = [{**task, "assignedTo": "Unassigned", "sliderValue": 5} for task in task_list]

    formatted_tasks = []
    for task in tasks:
        formatted_tasks.append({
            "id": str(task["TaskID"]),
            "name": task["TaskName"],
            "description": task["Instruction"],
            "image": f"/{task['ImageName']}",
            "image2": f"/{task['ImageName2']}" if task.get("ImageName2") else None,
            "time_human": task["Time_Human"],
            "time_human_real": task.get("Time_Human_Real") or task["Time_Human"],
            "time_robot": task["Time_Robot"],
            "assignedTo": task["assignedTo"],
            "sliderValue": task["sliderValue"],
            "RobotCode": task["RobotCode"],
            "fixedToHuman": str(task["RobotCode"]).strip().lower() == "cannot"

        })

    return formatted_tasks

@app.get("/robot/message")
def get_robot_message():
    message = robot_executor.robot_message
    execution_message = robot_executor.execution_message
    print(f"🔍 Robot message endpoint called, returning: message='{message}', executionMessage='{execution_message}'")
    return {"message": message, "executionMessage": execution_message}



@app.post("/start-execution")
def start_execution(tasks: List[dict]):
    """Start execution - update assigned task lists"""
    dependency_manager.update_assigned_tasks(tasks)
    
    # Set dependencies for current tasks
    current_human_task = dependency_manager.get_current_human_task()
    current_robot_task = dependency_manager.get_current_robot_task()
    
    if current_human_task:
        dependency_manager.set_human_task_dependencies(current_human_task)
    
    if current_robot_task:
        dependency_manager.set_robot_task_dependencies(current_robot_task)
    
    return {
        "status": "success",
        "human_assigned": dependency_manager.human_assigned_tasks,
        "robot_assigned": dependency_manager.robot_assigned_tasks,
        "current_human_task": current_human_task,
        "current_robot_task": current_robot_task
    }

@app.post("/complete-human-task")
def complete_human_task(task_name: str):
    """Complete a human task"""
    # Add to all finished tasks
    dependency_manager.add_to_all_finished_tasks(task_name)
    
    # Remove from human assigned tasks
    dependency_manager.remove_from_human_assigned_tasks(task_name)
    
    # Set dependencies for next human task
    next_human_task = dependency_manager.get_current_human_task()
    if next_human_task:
        dependency_manager.set_human_task_dependencies(next_human_task)
    
    return {
        "status": "success", 
        "task": task_name,
        "next_human_task": next_human_task,
        "human_assigned": dependency_manager.human_assigned_tasks
    }

@app.post("/complete-robot-task")
def complete_robot_task(task_name: str):
    """Complete a robot task"""
    # Add to all finished tasks
    dependency_manager.add_to_all_finished_tasks(task_name)
    
    # Remove from robot assigned tasks
    dependency_manager.remove_from_robot_assigned_tasks(task_name)
    
    # Set dependencies for next robot task
    next_robot_task = dependency_manager.get_current_robot_task()
    if next_robot_task:
        dependency_manager.set_robot_task_dependencies(next_robot_task)
    
    return {
        "status": "success", 
        "task": task_name,
        "next_robot_task": next_robot_task,
        "robot_assigned": dependency_manager.robot_assigned_tasks
    }

@app.get("/check-human-dependency")
def check_human_dependency():
    """Check if current human task dependencies are met"""
    current_task = dependency_manager.get_current_human_task()
    if not current_task:
        return {"allowed": True, "message": "No human tasks remaining"}
    
    print(f"🔍 Checking human task dependencies for: '{current_task}'")
    print(f"   Human task dependencies: {dependency_manager.human_task_dependency}")
    print(f"   All finished tasks: {dependency_manager.all_finished_tasks}")
    
    allowed, message = dependency_manager.check_human_dependencies(current_task)
    
    if allowed:
        print(f"✅ All human task dependencies met for '{current_task}'")
    else:
        print(f"❌ Human task dependencies not met for '{current_task}': {message}")
    
    return {
        "allowed": allowed,
        "message": message,
        "current_task": current_task,
        "dependencies": dependency_manager.human_task_dependency
    }

@app.get("/check-robot-dependency")
def check_robot_dependency():
    """Check if current robot task dependencies are met"""
    current_task = dependency_manager.get_current_robot_task()
    if not current_task:
        return {"allowed": True, "message": "No robot tasks remaining"}
    
    print(f"🔍 Checking robot task dependencies for: '{current_task}'")
    print(f"   Robot task dependencies: {dependency_manager.robot_task_dependency}")
    print(f"   All finished tasks: {dependency_manager.all_finished_tasks}")
    
    allowed, message = dependency_manager.check_robot_dependencies(current_task)
    
    if allowed:
        print(f"✅ All robot task dependencies met for '{current_task}'")
    else:
        print(f"❌ Robot task dependencies not met for '{current_task}': {message}")
    
    return {
        "allowed": allowed,
        "message": message,
        "current_task": current_task,
        "dependencies": dependency_manager.robot_task_dependency
    }

@app.get("/get-execution-state")
def get_execution_state():
    """Get current execution state"""
    return {
        "human_assigned_tasks": dependency_manager.human_assigned_tasks,
        "robot_assigned_tasks": dependency_manager.robot_assigned_tasks,
        "all_finished_tasks": dependency_manager.all_finished_tasks,
        "current_human_task": dependency_manager.get_current_human_task(),
        "current_robot_task": dependency_manager.get_current_robot_task(),
        "human_task_dependency": dependency_manager.human_task_dependency,
        "robot_task_dependency": dependency_manager.robot_task_dependency,
        # Full dep map keyed by task name — used by frontend to check whether
        # the currently displayed human task has unmet dependencies.
        "task_dependencies": dependency_manager.dependencies,
    }

@app.get("/debug-dependencies")
def debug_dependencies():
    """Debug endpoint to check dependency state"""
    return {
        "dependencies": dependency_manager.dependencies,
        "human_finished": dependency_manager.human_finished_tasks,
        "robot_finished": dependency_manager.robot_finished_tasks,
        "all_finished": dependency_manager.all_finished_tasks
    }

@app.get("/get-task-dependencies")
def get_task_dependencies():
    """Get all task dependencies for frontend grouping"""
    try:
        df = pd.read_excel(os.path.join(os.path.dirname(os.path.abspath(__file__)), "tasks.xlsx"))
        dependencies = {}
        group_names = {}
        all_task_names = []
        for _, row in df.iterrows():
            task_name = str(row["TaskName"]).strip()
            dep = str(row.get("Dependency", "")).strip()
            group_name = str(row.get("GroupName", "")).strip()
            all_task_names.append(task_name)
            
            if dep and dep.lower() != "nan":
                dependencies[task_name] = [d.strip() for d in dep.split(",")]
            else:
                dependencies[task_name] = []
            
            if group_name and group_name.lower() != "nan":
                group_names[task_name] = group_name
            else:
                group_names[task_name] = ""

        # Inspection must depend on EVERY other task — see DependencyManager.load_dependencies.
        if "Inspection" in dependencies:
            dependencies["Inspection"] = [t for t in all_task_names if t != "Inspection"]
        
        return {"dependencies": dependencies, "group_names": group_names}
    except Exception as e:
        print(f"❌ Error loading task dependencies: {e}")
        return {"dependencies": {}, "group_names": {}}


@app.get("/robot/state")
async def robot_state():
    try:
        if ROBOT_CONNECTED:
            return robot_executor.get_state()
        else:
            return {"state": "SIMULATED"}
    except Exception as e:
        return {"state": "UNKNOWN", "error": str(e)}

@app.get("/robot/debug-state")
async def robot_debug_state():
    """Debug endpoint to check robot state details"""
    if ROBOT_CONNECTED:
        state = robot_executor.get_state()
        state["debug_info"] = {
            "queue_cleared": len(robot_executor.queue) == 0,
            "executed_tasks_cleared": len(robot_executor.executed_tasks) == 0,
            "current_task_none": robot_executor.current_task is None,
            "is_running_false": not robot_executor.is_running,
            "started_false": not robot_executor.started,
            "all_tasks_completed_false": not robot_executor.all_tasks_completed,
            "orange_mode_false": not robot_executor.orange_mode
        }
        return state
    else:
        return {"state": "SIMULATED", "debug_info": "Robot not connected"}

@app.get("/robot/current_task")
async def get_current_robot_task():
    if ROBOT_CONNECTED:
        return {
            "current_task": robot_executor.current_task,
            "current_task_name": robot_executor.current_task_name,
            "is_running": robot_executor.is_running
        }
    else:
        return {"status": "bypassed", "detail": "Pause simulated"}



@app.get("/robot/current_task")
async def get_current_robot_task():
    if ROBOT_CONNECTED:
        return {"current_task": robot_executor.current_task}
    else:
        return {"status": "bypassed", "detail": "Pause simulated"}


@app.get("/robot/pause")
async def pause_robot():
    if ROBOT_CONNECTED:
        send_dashboard_command("pause")
        return {"status": "success", "detail": "Robot paused"}
    else:
        return {"status": "bypassed", "detail": "Pause simulated"}


@app.get("/robot/resume")
async def resume_robot():
    if ROBOT_CONNECTED:
        send_dashboard_command("play")
        return {"status": "success", "detail": "Robot resumed"}
    else:
        return {"status": "bypassed", "detail": "Resume simulated"}

@app.get("/robot/pause_processing")
async def pause_robot_processing():
    if ROBOT_CONNECTED:
        robot_executor.pause_processing()
        return {"status": "success", "detail": "Robot processing paused"}
    else:
        return {"status": "bypassed", "detail": "Pause processing simulated"}

@app.get("/robot/resume_processing")
async def resume_robot_processing():
    if ROBOT_CONNECTED:
        robot_executor.resume_processing()
        return {"status": "success", "detail": "Robot processing resumed"}
    else:
        return {"status": "bypassed", "detail": "Resume processing simulated"}

@app.get("/robot/execution_state")
async def get_robot_execution_state():
    if ROBOT_CONNECTED:
        return {
            "current_task": robot_executor.current_task,
            "executed_tasks": robot_executor.executed_tasks,
            "queued_tasks": robot_executor.queue
        }
    else:
        return {
            "current_task": "SIMULATED_TASK",
            "executed_tasks": [],
            "queued_tasks": []
        }

@app.get("/robot/current-task-image")
async def get_current_robot_task_image():
    """Get the image name for the current robot task from Excel"""
    if ROBOT_CONNECTED:
        try:
            df = pd.read_excel(os.path.join(os.path.dirname(os.path.abspath(__file__)), "tasks.xlsx"))
            current_task_name = robot_executor.get_current_task_name()
            
            if current_task_name:
                # Find the row with matching task name
                for _, row in df.iterrows():
                    if str(row["TaskName"]).strip() == current_task_name:
                        # Get ImageNameRobot if it exists, otherwise fallback to ImageName
                        image_name = row.get("ImageNameRobot", row.get("ImageName", "UR3e.png"))
                        return {
                            "task_name": current_task_name,
                            "image_name": image_name,
                            "has_image": True
                        }
            
            return {
                "task_name": current_task_name,
                "image_name": "UR3e.png",
                "has_image": False
            }
        except Exception as e:
            print(f"❌ Error getting robot task image: {e}")
            return {
                "task_name": robot_executor.get_current_task_name(),
                "image_name": "UR3e.png",
                "has_image": False,
                "error": str(e)
            }
    else:
        return {
            "task_name": "SIMULATED_TASK",
            "image_name": "UR3e.png",
            "has_image": False
        }

@app.post("/robot/reset")
async def reset_robot_state():
    if ROBOT_CONNECTED:
        robot_executor.reset()
        dependency_manager.reset()
        return {"status": "success", "detail": "Robot state and dependency manager reset"}
    else:
        return {"status": "bypassed", "detail": "Robot reset simulated"}

@app.post("/reset-dependencies")
async def reset_dependencies():
    """Reset only the dependency manager (finished task lists)"""
    dependency_manager.reset()
    return {"status": "success", "detail": "Dependency manager reset"}

@app.post("/robot/reset-pause-waiting")
async def reset_pause_waiting():
    """Reset the pause waiting time logic"""
    if ROBOT_CONNECTED:
        robot_executor.pause_reset_flag = True
        return {"status": "success", "detail": "Pause waiting time reset flag set"}
    else:
        return {"status": "bypassed", "detail": "Pause waiting time reset simulated"}



# Save features
SAVE_PATH = "participant_data.xlsx"

class TaskRecord(BaseModel):
    taskName: str
    allocationValue: int

class SaveRequest(BaseModel):
    participantId: str
    allocationTime: int
    startTime: int
    finishTime: int
    tasks: List[TaskRecord]


@app.get("/participant-count")
def participant_count():
    try:
        # Check if log file exists
        if not os.path.exists(LOG_FILE):
            return {"count": 0}
        
        # Read the log file to get unique participant IDs
        df = pd.read_excel(LOG_FILE)
        
        if df.empty:
            return {"count": 0}
        
        # Get unique participant IDs (excluding header)
        unique_participants = df['Participant ID'].dropna().unique()
        
        # Filter out non-participant entries (like "Robot")
        valid_participants = [p for p in unique_participants if str(p).startswith('P') and str(p)[1:].isdigit()]
        
        # Get the highest participant number
        if valid_participants:
            participant_numbers = [int(str(p)[1:]) for p in valid_participants]
            max_number = max(participant_numbers)
            print(f"🔍 Debug: Found participants: {valid_participants}, max number: {max_number}")
            return {"count": max_number}
        else:
            return {"count": 0}
            
    except Exception as e:
        print(f"❌ Error getting participant count: {e}")
        return {"count": 0}


@app.get("/previous-allocation")
def get_previous_allocation():
    try:
        print(f"🔍 Loading previous allocation from: {SAVE_PATH}")
        
        if not os.path.exists(SAVE_PATH):
            print(f"❌ File not found: {SAVE_PATH}")
            raise HTTPException(status_code=404, detail="participant_data.xlsx not found")

        df = pd.read_excel(SAVE_PATH)
        print(f"🔍 Excel file loaded, shape: {df.shape}")
        print(f"🔍 Columns: {list(df.columns)}")

        if df.empty or len(df.columns) <= 3:
            print(f"❌ No valid data found. Empty: {df.empty}, Columns: {len(df.columns)}")
            raise HTTPException(status_code=404, detail="No valid previous allocations found")

        last_row = df.iloc[-1]
        print(f"🔍 Last row data: {last_row.to_dict()}")
        tasks = []

        # Only iterate over task columns. The first 4 columns are metadata:
        # ["Participant ID", "Allocation Time", "Start Time", "Finish Time"]
        for col in df.columns[4:]:
            try:
                value = float(last_row[col])
                if not (0 <= value <= 10):  # Ensure it's within slider range
                    value = 5  # Default if invalid
                assigned_to = "Human" if value <= 5 else "Robot"
                print(f"🔍 Task: {col}, Value: {value}, Assigned: {assigned_to}")
            except (ValueError, TypeError):
                value = 5
                assigned_to = "Unassigned"
                print(f"🔍 Task: {col}, Invalid value, using default")

            tasks.append({
                "name": col,
                "assignedTo": assigned_to,
                "sliderValue": value
            })

        # Filter out any invalid values
        for t in tasks:
            if t["sliderValue"] is None or t["sliderValue"] != t["sliderValue"]:  # Check NaN
                t["sliderValue"] = 5

        print(f"✅ Loaded {len(tasks)} tasks from previous allocation")
        return tasks

    except HTTPException as e:
        raise e
    except Exception as e:
        print("❌ Error reading previous allocation:", e)
        raise HTTPException(status_code=500, detail=f"Internal error: {e}")





@app.post("/save")
def save_to_excel(data: SaveRequest):
    try:
        print(f"🔍 Debug: Received save request data: {data}")
        print(f"🔍 Debug: Data type: {type(data)}")
        print(f"🔍 Debug: Participant ID: {data.participantId}")
        print(f"🔍 Debug: Allocation Time: {data.allocationTime}")
        print(f"🔍 Debug: Start Time: {data.startTime}")
        print(f"🔍 Debug: Finish Time: {data.finishTime}")
        print(f"🔍 Debug: Tasks count: {len(data.tasks)}")
        for i, task in enumerate(data.tasks):
            print(f"🔍 Debug: Task {i}: {task.taskName} = {task.allocationValue}")
    except Exception as e:
        print(f"❌ Error in save endpoint: {e}")
        print(f"🔍 Debug: Error type: {type(e)}")
        print(f"🔍 Debug: Error details: {str(e)}")
        if "validation" in str(e).lower():
            raise HTTPException(status_code=422, detail=f"Validation error: {str(e)}")
        else:
            raise HTTPException(status_code=500, detail=f"Internal server error: {str(e)}")
    if os.path.exists(SAVE_PATH):
        wb = load_workbook(SAVE_PATH)
        ws = wb.active
    else:
        wb = Workbook()
        ws = wb.active
        ws.append(["Participant ID", "Allocation Time", "Start Time", "Finish Time"])  # Header

    # 🔹 Generate next available Participant ID if not provided
    if not data.participantId:
        next_id = f"P{ws.max_row}" if ws.max_row > 1 else "P1"
    else:
        next_id = data.participantId
    
    # Check & add any new task names to header
    existing_headers = [cell.value for cell in ws[1]]
    task_names = [t.taskName for t in data.tasks]
    for name in task_names:
        if name not in existing_headers:
            ws.cell(row=1, column=len(existing_headers)+1, value=name)
            existing_headers.append(name)

    # Build the new row
    row = [""] * len(existing_headers)
    row[0] = next_id
    row[1] = time.strftime("%H:%M:%S", time.localtime(data.allocationTime / 1000))
    row[2] = time.strftime("%H:%M:%S", time.localtime(data.startTime / 1000))
    row[3] = time.strftime("%H:%M:%S", time.localtime(data.finishTime / 1000))

    for task in data.tasks:
        idx = existing_headers.index(task.taskName)
        row[idx] = task.allocationValue

    ws.append(row)
    wb.save(SAVE_PATH)
    return {"status": "success", "participantId": next_id}


# Backend Logging
from pydantic import BaseModel
from openpyxl import Workbook, load_workbook
from datetime import datetime
from threading import Lock
import re

# ═══════════════════════════════════════════════════════════════════
# LOGGING SYSTEM — Master + Individual Excel logs
# ═══════════════════════════════════════════════════════════════════
log_lock      = Lock()
_BACKEND_DIR   = os.path.dirname(os.path.abspath(__file__))
MASTER_LOG    = os.path.join(_BACKEND_DIR, "TaskMind_Master_Log.xlsx")
# All_Participants_Summary.xlsx — same row shape as the master log, kept as
# a separate file purely for convenience (open one file, see every participant).
# NOTE: ALL_PART_LOG/ALL_PART_COLS were referenced by get_or_create_all_participants()
# and log_scenario_complete() but never actually defined anywhere in this file —
# every real-scenario completion (A/B/C/D) was crashing with a NameError at the
# "All_Participants_Summary.xlsx" write step. Fixed here (ALL_PART_COLS is set
# right after MASTER_COLS is defined below, since it mirrors that schema).
ALL_PART_LOG  = os.path.join(_BACKEND_DIR, "All_Participants_Summary.xlsx")
INDIVIDUAL_DIR = os.path.join(_BACKEND_DIR, "participant_logs")  # parent folder
COUNTER_FILE  = "participant_counter.txt"

os.makedirs(INDIVIDUAL_DIR, exist_ok=True)

def participant_folder(pid: str) -> str:
    """Return (and create) the folder for a given participant: participant_logs/P001/"""
    folder = os.path.join(INDIVIDUAL_DIR, pid)
    os.makedirs(folder, exist_ok=True)
    return folder

# ── Participant ID "stack" ───────────────────────────────────────────────────
# The next participant number is derived from a persistent, on-disk record of
# which participants have ACTUALLY been confirmed complete — not from a
# separate counter file that can silently drift out of sync with what's
# really in participant_logs/ (e.g. if you copy/replace the project folder
# and the old counter file doesn't match the new folder's contents). As long
# as this file travels together with participant_logs/ (they're both inside
# backend/), the next ID is always consistent with what's actually stored.
COMPLETED_FILE = os.path.join(_BACKEND_DIR, "completed_participants.json")

def _load_completed_ids() -> list:
    """
    Returns the list of participant numbers confirmed as fully completed
    (reached the Thank You page) — the "stack" the next ID is derived from.
    """
    try:
        if os.path.exists(COMPLETED_FILE):
            with open(COMPLETED_FILE) as f:
                data = json.load(f)
                return sorted(set(int(x[1:]) for x in data if str(x).startswith("P")))
    except Exception as e:
        print(f"⚠️ Could not read {COMPLETED_FILE}: {e}")

    # No stack file yet — bootstrap it once, sensibly, rather than starting
    # from a guess every time. Prefer the OLD counter file if this project
    # was previously using the earlier counter-only design (treats 1..N as
    # already completed, matching that design's behaviour). Otherwise fall
    # back to scanning participant_logs/ for folders that look genuinely
    # complete (all 4 scenario files present).
    nums = []
    try:
        if os.path.exists(COUNTER_FILE):
            with open(COUNTER_FILE) as f:
                n = int(f.read().strip())
                if n > 0:
                    nums = list(range(1, n + 1))
    except Exception:
        pass
    if not nums and os.path.exists(INDIVIDUAL_DIR):
        try:
            for d in os.listdir(INDIVIDUAL_DIR):
                if not d.startswith("P"):
                    continue
                folder = os.path.join(INDIVIDUAL_DIR, d)
                has_all_four = all(
                    os.path.exists(os.path.join(folder, f"{d}_{sc}.xlsx"))
                    for sc in ["A", "B", "C", "D"]
                )
                if has_all_four:
                    try: nums.append(int(d[1:]))
                    except: pass
        except Exception:
            pass
    if nums:
        try:
            with open(COMPLETED_FILE, "w") as f:
                json.dump([f"P{n:03d}" for n in sorted(set(nums))], f)
        except Exception as e:
            print(f"⚠️ Could not write bootstrap {COMPLETED_FILE}: {e}")
    return sorted(set(nums))

def peek_next_id() -> int:
    """What number comes next — purely read-only, marks nothing as used."""
    completed = _load_completed_ids()
    return (max(completed) if completed else 0) + 1

def mark_participant_completed(pid: str) -> str:
    """
    THE single place a participant number is permanently committed. Called
    only when a participant reaches the Thank You page having genuinely
    finished training, scoring, and all 4 scenarios. Appends to the on-disk
    stack of completed IDs, so this number can never be re-issued to anyone
    else — and because this file lives alongside participant_logs/, the two
    always stay consistent even if you copy this whole folder elsewhere.
    """
    with log_lock:
        completed = set(_load_completed_ids())
        try:
            completed.add(int(pid[1:]))
        except Exception:
            pass
        try:
            with open(COMPLETED_FILE, "w") as f:
                json.dump([f"P{n:03d}" for n in sorted(completed)], f)
        except Exception as e:
            print(f"❌ Could not write {COMPLETED_FILE}: {e}")
        return pid

def get_next_participant_id() -> str:
    """
    Legacy helper — kept only for the old /claim-participant-id and
    /get-next-participant-id endpoints below, which predate the peek/confirm
    design and are not used by the current frontend flow. Deliberately
    READ-ONLY (just returns the next available ID) rather than marking
    anything as completed, so a stray call to one of those old endpoints
    can never corrupt the completed-participants stack.
    """
    return f"P{peek_next_id():03d}"

# ── Master log ───────────────────────────────────────────────────────────────
# ════════════════════════════════════════════════════════════════════
# NEW STORAGE LAYOUT (per participant):
#
#   participant_logs/
#     P001/
#       P001_Scores.xlsx     ← preference scores for every task (written once,
#                               right after the scoring page, before any scenario runs)
#       P001_Order.xlsx      ← the randomised scenario order for this participant
#       P001_A.xlsx          ← full log for Scenario A, from SCENARIO_START to
#                               SCENARIO_END (Events / Summary / Task_Preferences / Inspections)
#       P001_B.xlsx          ← same, for Scenario B
#       P001_C.xlsx          ← same, for Scenario C
#       P001_D.xlsx          ← same, for Scenario D
#
# Training runs (T1/T2/T3) are intentionally NEVER logged — no files are
# created for them, per the study design (only the 4 real scenarios matter).
#
# A combined TaskMind_Master_Log.xlsx (one row per participant per scenario,
# across everyone) is still kept alongside this for quick aggregate analysis.
# ════════════════════════════════════════════════════════════════════
EXPERIMENT_SCENARIOS = {"A", "B", "C", "D"}   # real experiment scenarios
TRAINING_SCENARIOS   = {"T1", "T2", "T3"}      # training runs — logged separately
ALL_LOGGED_SCENARIOS = EXPERIMENT_SCENARIOS | TRAINING_SCENARIOS

MASTER_COLS = [
    "Participant_ID", "Session_Date", "Scenario", "Scenario_Order",
    "Start_Time", "End_Time", "Total_Time_s", "Human_Time_s", "Robot_Time_s",
    "Human_Wait_s", "Robot_Wait_s",
    "Planned_Optimal_s",
    "Efficiency_Ratio_pct", "Time_Sacrifice_pct",
    "Human_Task_Count", "Robot_Task_Count",
    "Human_Tasks", "Robot_Tasks",
    "PSS_pct", "Preference_Gain_pct", "PV_pct",
    "Inspection_Checked", "Inspection_Fixed", "Notes",
]
# All_Participants_Summary.xlsx mirrors the master log's schema exactly.
ALL_PART_COLS = MASTER_COLS

def _ensure_correct_schema(path, sheet_name, expected_cols):
    """
    Guards against the exact bug that caused "shifted" / misaligned columns
    in the Master Log and per-participant files: this project's column list
    has grown over time (e.g. Human_Time_s, Human_Wait_s were added later).
    Old code only checked "does the file exist?" before appending new rows —
    it never checked whether an EXISTING file's header row still matched the
    CURRENT column list. If it didn't, new (longer) rows were appended under
    an old (shorter) header, so column N's data would silently land under
    column N-2's label — exactly the "recorded in a shifted way" symptom.

    This checks the given sheet's header row against expected_cols. If it
    doesn't match, the stale file is renamed aside (with a timestamp, so
    nothing is ever deleted) and the caller creates a fresh file with the
    correct, currently-aligned schema. Returns True if the file needs to be
    (re)created, False if it already exists with the correct schema.
    """
    from openpyxl import load_workbook
    if not os.path.exists(path):
        return True
    try:
        wb = load_workbook(path, read_only=True)
        if sheet_name not in wb.sheetnames:
            wb.close()
            return True
        ws = wb[sheet_name]
        existing_header = [c.value for c in next(ws.iter_rows(min_row=1, max_row=1))]
        wb.close()
        if existing_header == expected_cols:
            return False
        # Schema mismatch — archive the stale file, don't touch/delete it.
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        base, ext = os.path.splitext(path)
        archived = f"{base}_OLDSCHEMA_{stamp}{ext}"
        os.rename(path, archived)
        print(f"⚠️ Schema mismatch in {os.path.basename(path)} ('{sheet_name}') — "
              f"archived old file as {os.path.basename(archived)}, creating fresh one.")
        return True
    except Exception as e:
        print(f"_ensure_correct_schema error for {path}: {e}")
        return False  # don't risk clobbering a file we failed to read correctly

SCORES_COLS = ["Task_ID", "Task_Name", "Task_Type", "Complexity", "Fixed_To_Human", "Preference_Score"]

ORDER_COLS = ["Run_Number", "Scenario", "Assigned_At"]

EVENTS_COLS = [
    "Time", "Event", "Task_ID", "Task_Name", "Task_Type", "Complexity",
    "Assigned_To", "Time_Since_Start_s", "Preference_Score", "Details",
]

# One row per participant per scenario — the "how did this run go" summary.
# Column definitions:
#   Total_Time_s         : wall-clock seconds from Start to Finish button press
#   Human_Time_s          : seconds elapsed when the human finished their LAST
#                          assigned task (their own effective completion time)
#   Robot_Time_s          : seconds elapsed when the robot finished its LAST
#                          assigned task (its own effective completion time)
#   Planned_Optimal_s    : fastest possible makespan from greedy allocation (time reference)
#   Time_Violation_pct   : (Total - Optimal) / Optimal × 100  → 0% = as fast as possible
#   Efficiency_Ratio_pct : Total_Time_A / Total_Time_this × 100. A=100% by definition.
#   PSS_pct              : Preference Satisfaction Score — % of total preference score (0-8) given to human
#   PV_pct               : Preference Violation Score — avg score (0-8) of robot tasks / 8 × 100
#                          High PV = robot got preferred tasks. Low PV = robot got low-scored tasks.
# Summary sheet columns — one row per participant per scenario.
#
# METRIC DEFINITIONS:
#   Total_Time_s         : wall-clock seconds from Start to Finish button
#   Human_Time_s          : seconds from scenario start until the human's own
#                          last task finished. Independent of the robot's chain —
#                          shows how long the human's own work actually took.
#   Robot_Time_s          : same idea for the robot — seconds until the robot's
#                          last assigned task finished. Whichever of Human_Time_s /
#                          Robot_Time_s is larger is the bottleneck for that run;
#                          it should be close to (but never exceed) Total_Time_s.
#   Human_Wait_s          : total seconds the human spent BLOCKED waiting on the
#                          robot to finish a dependency, accumulated over ~2s
#                          polling intervals while blocked. Analysis-friendly
#                          measure of idle/waiting time per operator per run.
#   Robot_Wait_s          : same idea — total seconds the robot spent idle
#                          waiting on the human to finish a dependency.
#   Planned_Optimal_s    : fastest possible makespan (greedy: each task to faster agent)
#   Time_Violation_pct   : (Total_Time - Optimal) / Optimal × 100
#                          0% = as fast as possible (Scenario A ideal)
#                          Higher = more time sacrificed for preference
#   Efficiency_Ratio_pct : Total_Time_A / Total_Time_this × 100. A=100% by definition.
#                          100% = perfectly efficient. Inverse of violation.
#   Human_Task_Count     : number of flexible tasks assigned to human
#   Robot_Task_Count     : number of flexible tasks assigned to robot
#   PSS_pct              : Preference Satisfaction Score
#                          = sum(scores of human tasks) / sum(all scores) × 100
#                          Scores are 0-8, used twice (each value for 2 tasks).
#                          100% = human got all their preferred tasks.
#   PV_pct               : Preference Violation Score
#                          = [sum(scores of robot tasks) / robot_task_count] / 8 × 100
#                          Low = robot got low-scored tasks (good, no violation)
#                          High = robot got high-scored tasks (violation)
#   Inspection_Checked   : total inspection items marked "correct" across all popups
#   Inspection_Fixed     : total inspection items marked "fixed" (needed correction)
SUMMARY_COLS = [
    "Participant_ID", "Scenario", "Run_Number", "Session_Date",
    "Start_Time", "End_Time",
    "Total_Time_s", "Human_Time_s", "Robot_Time_s",
    "Human_Wait_s", "Robot_Wait_s",
    "Planned_Optimal_s",
    "Efficiency_Ratio_pct",
    "Time_Sacrifice_pct",      # (Total - ScenA_Total) / ScenA_Total × 100. 0% for A.
    "Human_Task_Count", "Robot_Task_Count",
    "Human_Tasks", "Robot_Tasks",
    "PSS_pct",
    "Preference_Gain_pct",     # PSS_this - PSS_A. 0% for A. Grows B→C→D.
    "PV_pct",
    "Inspection_Checked", "Inspection_Fixed",
    "Notes",
]

TASK_PREF_COLS = [
    "Task_ID", "Task_Name", "Task_Type", "Complexity", "Complexity_Label",
    "Preference_Score", "Assigned_To", "Fixed_To_Human",
    "Planned_Time_Human_s", "Planned_Time_Robot_s", "Actual_Duration_s",
    "Match", "Score_Category",
]

# Per-inspection "error" record: how many items the human had to fix, per task.
INSPECTION_COLS = ["Time", "Task_Name", "Assigned_To", "Fixed_Count", "Item_States"]

# One row per participant — the post-training, pre-scoring "what does
# preference mean to you" check-in. Lives in its own sheet in the master
# log, separate from the numeric per-scenario data.
PREF_SURVEY_COLS = ["Participant_ID", "Session_Date", "Time", "Category", "Explanation"]

def style_header(ws, color_hex):
    from openpyxl.styles import Font, PatternFill, Alignment
    for cell in ws[1]:
        cell.font      = Font(bold=True, color="FFFFFF")
        cell.fill      = PatternFill("solid", fgColor=color_hex)
        cell.alignment = Alignment(horizontal="center", wrap_text=False)
    ws.row_dimensions[1].height = 18

def auto_width(ws):
    from openpyxl.utils import get_column_letter
    for col in ws.columns:
        w = max((len(str(c.value or "")) for c in col), default=8)
        ws.column_dimensions[get_column_letter(col[0].column)].width = min(w + 2, 45)

# One row per participant × scenario × task — the granular "what happened
# to every single task" record, aggregated across ALL participants in the
# master log (and, per-participant, in each scenario file's Task_Preferences
# sheet). This is what answers "how long did each task actually take" and
# "which operator did it" at a glance, without opening 25 separate files.
TASK_DETAILS_COLS = [
    "Participant_ID", "Scenario", "Task_ID", "Task_Name",
    "Assigned_To", "Fixed_To_Human", "Preference_Score",
    "Planned_Time_Human_s", "Planned_Time_Robot_s", "Actual_Duration_s",
]

def get_or_create_master():
    from openpyxl import Workbook, load_workbook
    if _ensure_correct_schema(MASTER_LOG, "Master", MASTER_COLS):
        wb = Workbook(); ws = wb.active
        ws.title = "Master"
        ws.append(MASTER_COLS)
        style_header(ws, "5A7EF5")
        auto_width(ws)
        # Separate sheet for the post-training preference check-in question —
        # kept apart from the numeric per-scenario rows above.
        ws2 = wb.create_sheet("Preference_Understanding")
        ws2.append(PREF_SURVEY_COLS)
        style_header(ws2, "8E5AF5")
        auto_width(ws2)
        # Separate sheet for per-task granularity (every task, every
        # participant, every scenario, in one place) — see TASK_DETAILS_COLS.
        ws3 = wb.create_sheet("Task_Details")
        ws3.append(TASK_DETAILS_COLS)
        style_header(ws3, "1A6B5A")
        auto_width(ws3)
        wb.save(MASTER_LOG); wb.close()
    wb = load_workbook(MASTER_LOG)
    # Backfill sheets for master logs created before these features existed.
    if "Preference_Understanding" not in wb.sheetnames:
        ws2 = wb.create_sheet("Preference_Understanding")
        ws2.append(PREF_SURVEY_COLS)
        style_header(ws2, "8E5AF5")
        auto_width(ws2)
    if "Task_Details" not in wb.sheetnames:
        ws3 = wb.create_sheet("Task_Details")
        ws3.append(TASK_DETAILS_COLS)
        style_header(ws3, "1A6B5A")
        auto_width(ws3)
    return wb


def get_or_create_all_participants():
    """
    All_Participants_Summary.xlsx — one row per participant per scenario.
    Designed for cross-participant analysis: open once, see everything.
    Written to after each scenario completes (same time as master log).
    """
    from openpyxl import Workbook, load_workbook
    if _ensure_correct_schema(ALL_PART_LOG, "All_Participants", ALL_PART_COLS):
        wb = Workbook(); ws = wb.active
        ws.title = "All_Participants"
        ws.append(ALL_PART_COLS)
        style_header(ws, "1A6B5A")
        auto_width(ws)
        wb.save(ALL_PART_LOG); wb.close()
    return load_workbook(ALL_PART_LOG)

def scenario_file_path(pid, scenario):
    return os.path.join(participant_folder(pid), f"{pid}_{scenario}.xlsx")

def scores_file_path(pid):
    return os.path.join(participant_folder(pid), f"{pid}_Scores.xlsx")

def order_file_path(pid):
    return os.path.join(participant_folder(pid), f"{pid}_Order.xlsx")

def get_or_create_scenario_workbook(pid, scenario):
    """
    participant_logs/P001/P001_A.xlsx (etc.) — created the first time this
    scenario is logged for this participant. Sheets:
      Events            — full time-stamped log, one row per event, from
                           SCENARIO_START to SCENARIO_END
      Summary           — one row, filled in when the scenario finishes
      Task_Preferences  — one row per flexible task: score given vs where it
                           was actually assigned (RQ3 — preference vs allocation)
      Inspections       — one row per inspection popup confirmed, with the
                           fixed-item count (the "errors done" record)
    """
    from openpyxl import Workbook, load_workbook
    path = scenario_file_path(pid, scenario)
    if _ensure_correct_schema(path, "Summary", SUMMARY_COLS):
        wb = Workbook()
        ws = wb.active; ws.title = "Events"
        ws.append(EVENTS_COLS)
        style_header(ws, "43C6AC")

        ws2 = wb.create_sheet("Summary")
        ws2.append(SUMMARY_COLS)
        style_header(ws2, "5A7EF5")

        ws3 = wb.create_sheet("Task_Preferences")
        ws3.append(TASK_PREF_COLS)
        style_header(ws3, "FF9800")

        ws4 = wb.create_sheet("Inspections")
        ws4.append(INSPECTION_COLS)
        style_header(ws4, "E53935")

        wb.save(path); wb.close()
    return load_workbook(path), path

def scenario_label(sc):
    """Human-readable name for a scenario, used in Excel headers."""
    return {"T1":"Training 1","T2":"Training 2","T3":"Training 3",
            "A":"Scenario A","B":"Scenario B","C":"Scenario C","D":"Scenario D"}.get(sc, sc)

def get_or_create_training_workbook(pid, run):
    """
    participant_logs/P001/P001_Training1.xlsx  (run = "T1"/"T2"/"T3")
    Sheets mirror the experiment workbooks:
      Events           — timestamped task log (HUMAN_TASK_COMPLETE etc.)
      Summary          — single row filled when training run finishes
      TrainingTimes    — per-task human duration recorded during this run
    """
    from openpyxl import Workbook, load_workbook
    label = scenario_label(run)                     # "Training 1" etc.
    fname = f"{pid}_{label.replace(' ','')}.xlsx"   # P001_Training1.xlsx
    log_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                           "participant_logs", pid)
    os.makedirs(log_dir, exist_ok=True)
    path = os.path.join(log_dir, fname)

    if not os.path.exists(path):
        wb = Workbook()

        # Events sheet
        ws = wb.active; ws.title = "Events"
        ws.append(["Timestamp","ParticipantID","Run","Event",
                   "TaskID","TaskName","AssignedTo","ElapsedSec","Details"])
        style_header(ws, "43C6AC")

        # Summary sheet
        ws2 = wb.create_sheet("Summary")
        ws2.append(["ParticipantID","Run","Label","TotalTimeSec",
                    "HumanTasks","RobotTasks","StartTime","EndTime","Notes"])
        style_header(ws2, "5A7EF5")

        # TrainingTimes sheet — per-task human durations
        ws3 = wb.create_sheet("TrainingTimes")
        ws3.append(["TaskName","DurationSec","Notes"])
        style_header(ws3, "FF9800")

        wb.save(path); wb.close()
    return load_workbook(path), path


# ── Pydantic models ──────────────────────────────────────────────────────────
class LogEvent(BaseModel):
    participantId: str
    event: str
    details: dict = {}
    scenario: str = ""

# ── Endpoints ────────────────────────────────────────────────────────────────
@app.get("/participant-session-valid/{pid}")
def participant_session_valid(pid: str):
    """
    Used by the frontend to sanity-check a session ID it has saved in the
    browser's localStorage (to survive page reloads mid-session) BEFORE
    resuming it. If the backend has since been reset (e.g. via
    reset_for_experiment.py, run between test sessions the night before a
    real experiment), that saved ID's folder no longer exists — this lets
    the frontend detect that and safely discard the stale saved session
    instead of resuming a participant ID that no longer has any data,
    which would otherwise silently create a fresh, empty folder under a
    stale/unexpected number rather than correctly starting over at P001.
    """
    exists = os.path.isdir(os.path.join(INDIVIDUAL_DIR, pid))
    return {"participantId": pid, "exists": exists}

@app.get("/peek-next-participant-id")
def peek_next_id_endpoint():
    """Returns what the next ID will be WITHOUT incrementing — safe to call anytime."""
    n = peek_next_id()
    return {"next_number": n, "participantId": f"P{n:03d}"}

@app.post("/claim-participant-id")
def claim_participant_id():
    """Actually increments the counter and returns the new ID. Call ONCE per participant."""
    pid = get_next_participant_id()
    return {"participantId": pid, "next_number": int(pid[1:])}

@app.post("/confirm-participant-completion")
def confirm_participant_completion(data: dict):
    """
    Call this ONCE, exactly when a participant reaches the final Thank You
    page — i.e. only after they have genuinely completed training, scoring,
    and all 4 scenarios.

    The participant's real P00N ID (e.g. "P003") is shown and used for every
    file from the very start of their session (peeked via
    /peek-next-participant-id, NOT claimed) — this is deliberate, so the
    researcher can write the correct ID on paper questionnaires throughout
    the session, and every file (Order, Training, A/B/C/D, Summary) is
    already named correctly with no renaming needed at any point.

    This endpoint does exactly one thing: permanently commits that number by
    adding it to the on-disk completed-participants stack, so the NEXT
    participant gets the next number instead of this same one being
    re-issued. If a participant never reaches this point (session
    abandoned), nothing is added to the stack — a fresh attempt started
    afterwards will correctly be offered the SAME number again, since it
    was never truly consumed. No files are renamed or moved by this call;
    the participant's files and folder structure are untouched, exactly as
    already written under their P00N name.
    Body: {"participantId": "P003"}  (the ID that was peeked/used all session)
    """
    try:
        expected_id = data.get("participantId", "")
        if not expected_id:
            return {"status": "error", "message": "participantId required"}
        confirmed_id = mark_participant_completed(expected_id)  # the actual, authoritative commit
        return {"status": "ok", "participantId": confirmed_id}
    except Exception as e:
        print(f"❌ confirm-participant-completion error: {e}")
        return {"status": "error", "message": str(e)}

@app.get("/get-next-participant-id")
def get_next_id_endpoint():
    """Legacy — kept for backwards compat. Use POST /claim-participant-id instead."""
    pid = get_next_participant_id()
    return {"participantId": pid, "next_number": int(pid[1:])}

@app.get("/participant-count")
def participant_count():
    return {"count": peek_next_id() - 1}

@app.get("/get-training-times/{pid}")
def get_training_times(pid: str):
    """
    Read per-task human durations from P001_Training1.xlsx Events sheet.
    T1 assigns all tasks to the human, so every HUMAN_TASK_COMPLETE row
    in the Events sheet is a clean individual time measurement.

    Returns: { "times": { "Hospital_base": 14, "Museum": 6, ... } }
    The frontend uses these as personalised time weights (T̄_H) for A-D.
    """
    from openpyxl import load_workbook
    try:
        label = scenario_label("T1")                         # "Training 1"
        fname = f"{pid}_{label.replace(' ','')}.xlsx"        # P001_Training1.xlsx
        path  = os.path.join(
            os.path.dirname(os.path.abspath(__file__)),
            "participant_logs", pid, fname
        )
        if not os.path.exists(path):
            return {"times": {}, "note": f"{fname} not found — T1 not yet completed"}

        wb = load_workbook(path, read_only=True)
        ws = wb["Events"]

        # Column layout (from get_or_create_training_workbook):
        # 0:Timestamp 1:ParticipantID 2:Run 3:Event
        # 4:TaskID  5:TaskName  6:AssignedTo  7:ElapsedSec  8:Details
        times = {}
        for row in ws.iter_rows(min_row=2, values_only=True):
            if not row or row[3] != "HUMAN_TASK_COMPLETE":
                continue
            task_name = row[5]
            elapsed   = row[7]
            if task_name and elapsed not in (None, ""):
                try:
                    times[str(task_name).strip()] = float(elapsed)
                except (ValueError, TypeError):
                    pass

        wb.close()
        print(f"T1 times loaded for {pid}: {len(times)} tasks")
        return {"times": times, "source": fname, "tasks_found": len(times)}
    except Exception as e:
        print(f"get-training-times error for {pid}: {e}")
        return {"times": {}, "error": str(e)}


@app.post("/save-training-times")
def save_training_times(data: dict):
    """
    Legacy endpoint — kept for compatibility. Times are now read directly
    from P001_Training1.xlsx by /get-training-times/{pid}.
    Still writes a JSON backup for debugging purposes.
    """
    import json
    pid   = data.get("participantId", "unknown")
    times = data.get("times", {})
    try:
        log_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                               "participant_logs", pid)
        os.makedirs(log_dir, exist_ok=True)
        json_path = os.path.join(log_dir, f"{pid}_TrainingTimes.json")
        with open(json_path, "w") as f:
            json.dump(times, f, indent=2)
        return {"status": "ok", "participantId": pid, "tasks_recorded": len(times)}
    except Exception as e:
        return {"status": "error", "message": str(e)}


@app.post("/log-scenario-order")
def log_scenario_order(data: dict):
    """
    Saves the randomised A/B/C/D scenario order for this participant to
    participant_logs/P001/P001_Order.xlsx. Call this ONCE, right after the
    order is generated (before any scenario runs) — see AppRouter.js's
    claimId().
    """
    with log_lock:
        try:
            from openpyxl import Workbook
            pid = data.get("participantId", "unknown")
            order = data.get("order", []) or []
            path = order_file_path(pid)
            wb = Workbook(); ws = wb.active; ws.title = "Order"
            ws.append(ORDER_COLS)
            style_header(ws, "5A7EF5")
            now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            for i, sc in enumerate(order):
                ws.append([i + 1, sc, now])
            auto_width(ws)
            wb.save(path); wb.close()
            print(f"✅ Logged scenario order for {pid}: {order}")
            return {"status": "ok", "participantId": pid}
        except Exception as e:
            print(f"❌ log_scenario_order: {e}")
            return {"status": "error", "message": str(e)}

@app.post("/log-scores")
def log_scores(data: dict):
    """
    Saves the participant's preference scores (one per flexible task) to
    participant_logs/P001/P001_Scores.xlsx. Call this ONCE, right after the
    scoring page — see AppRouter.js's handleScoringComplete(). This endpoint
    did not exist before (the frontend was calling it, but it silently 404'd
    — scores were never actually saved).
    """
    with log_lock:
        try:
            from openpyxl import Workbook
            pid = data.get("participantId", "unknown")
            scores = data.get("scores", {}) or {}
            path = scores_file_path(pid)

            df = pd.read_excel(os.path.join(os.path.dirname(os.path.abspath(__file__)), "tasks.xlsx"))
            wb = Workbook(); ws = wb.active; ws.title = "Scores"
            ws.append(SCORES_COLS)
            style_header(ws, "5A7EF5")
            for _, row in df.iterrows():
                tid = int(row["TaskID"])
                fixed = str(row["RobotCode"]).strip().lower() == "cannot"
                task_type = row["Task_Type"] if "Task_Type" in df.columns and pd.notna(row.get("Task_Type")) else row.get("TaskType", "")
                complexity = row["Task_Complexity"] if "Task_Complexity" in df.columns and pd.notna(row.get("Task_Complexity")) else row.get("Complexity", "")
                score = scores.get(str(tid), scores.get(tid, ""))
                ws.append([tid, str(row["TaskName"]).strip(), task_type, complexity,
                           "Yes" if fixed else "No", score])
            auto_width(ws)
            wb.save(path); wb.close()
            print(f"✅ Logged scores for {pid}")
            return {"status": "ok", "participantId": pid}
        except Exception as e:
            print(f"❌ log_scores: {e}")
            return {"status": "error", "message": str(e)}

@app.post("/log-preference-survey")
def log_preference_survey(data: dict):
    """
    Records the one-question "what does preference mean to you" check-in,
    shown after training and before scoring (see AppRouter.js's
    PreferenceCheckIn / handlePreferenceCheckIn). Stored in its own
    'Preference_Understanding' sheet in the master log — separate from the
    numeric per-scenario data — so qualitative answers are easy to read
    across all participants in one place.
    """
    with log_lock:
        try:
            pid = data.get("participantId", "unknown")
            category = data.get("category", "")
            explanation = data.get("explanation", "")
            now = datetime.now()

            wb = get_or_create_master()
            ws = wb["Preference_Understanding"]
            ws.append([
                pid, now.strftime("%Y-%m-%d"), now.strftime("%H:%M:%S"),
                category, explanation,
            ])
            auto_width(ws)
            wb.save(MASTER_LOG); wb.close()

            print(f"✅ Logged preference check-in for {pid}: {category}")
            return {"status": "ok", "participantId": pid}
        except Exception as e:
            print(f"❌ log_preference_survey: {e}")
            return {"status": "error", "message": str(e)}

@app.post("/log-event")
def log_event(data: LogEvent):
    """
    Logs a single event into participant_logs/P001/P001_<scenario>.xlsx's
    Events sheet. Training runs (T1/T2/T3) and events with no scenario are
    intentionally skipped — not logged by design.
    """
    with log_lock:
        try:
            now = datetime.now()
            det = data.details or {}
            scenario = (data.scenario or det.get("scenario", "") or "").strip()

            if scenario not in ALL_LOGGED_SCENARIOS:
                return {"status": "skipped", "reason": "no valid scenario set"}

            # Training runs → training workbook; experiment runs → scenario workbook
            if scenario in TRAINING_SCENARIOS:
                wb, path = get_or_create_training_workbook(data.participantId, scenario)
                ws = wb["Events"]
            else:
                wb, path = get_or_create_scenario_workbook(data.participantId, scenario)
                ws = wb["Events"]

            def pick(*keys, default=""):
                for k in keys:
                    v = det.get(k)
                    if v not in (None, ""):
                        return v
                return default

            task_id     = pick("task_id", "taskId")
            task_name   = pick("task_name", "taskName")
            task_type   = pick("task_type", "taskType")
            complexity  = pick("complexity", "task_complexity")
            assigned_to = pick("assigned_to", "assignedTo")
            time_since  = pick("cumulative_s", "elapsed_s", "time_since_start_s")
            pref_score  = pick("preference_score", "score")

            KNOWN_KEYS = {
                "scenario", "task_id", "taskId", "task_name", "taskName",
                "task_type", "taskType", "complexity", "task_complexity",
                "assigned_to", "assignedTo", "cumulative_s", "elapsed_s",
                "time_since_start_s", "preference_score", "score",
            }
            leftover = {k: v for k, v in det.items() if k not in KNOWN_KEYS}

            if scenario in TRAINING_SCENARIOS:
                # Training workbook Events sheet uses simpler columns
                ws.append([
                    now.strftime("%H:%M:%S.%f")[:-3],
                    data.participantId,
                    scenario,
                    data.event,
                    task_id, task_name, assigned_to,
                    time_since,
                    str(leftover) if leftover else "",
                ])
            else:
                ws.append([
                    now.strftime("%H:%M:%S.%f")[:-3],
                    data.event, task_id, task_name, task_type, complexity,
                    assigned_to, time_since, pref_score,
                    str(leftover) if leftover else "",
                ])

            # Inspection confirmations also get a clean dedicated row — this is
            # the "errors done" record: how many items had to be fixed, per task.
            if data.event == "INSPECTION_CONFIRMED" and scenario not in TRAINING_SCENARIOS:
                insp = wb["Inspections"]
                insp.append([
                    now.strftime("%H:%M:%S"),
                    pick("taskName", "task_name"),
                    pick("assigned_to", "assignedTo", default="Human"),
                    pick("fixedCount", "fixed_count", default=0),
                    str(pick("itemStates", "item_states", default={})),
                ])

            wb.save(path); wb.close()
            return {"status": "ok"}
        except Exception as e:
            print(f"❌ log_event: {e}")
            return {"status": "error", "message": str(e)}

def _count_completed_scenarios(pid):
    """How many of A/B/C/D already have a completed Summary row for this participant."""
    from openpyxl import load_workbook
    count = 0
    for sc in ["A", "B", "C", "D"]:
        p = scenario_file_path(pid, sc)
        if not os.path.exists(p):
            continue
        try:
            wb = load_workbook(p, read_only=True)
            if "Summary" in wb.sheetnames:
                rows = list(wb["Summary"].iter_rows(min_row=2, values_only=True))
                if any(row and any(c not in (None, "") for c in row) for row in rows):
                    count += 1
            wb.close()
        except Exception:
            pass
    return count

def _get_scenario_a_baseline(pid):
    """
    Read Scenario A's Total_Time_s and PSS_pct from P001_A.xlsx Summary sheet.
    Returns (total_time_a, pss_a) or (None, None) if A not yet completed.
    Used to compute Time_Sacrifice_pct and Preference_Gain_pct for B, C, D.
    """
    try:
        from openpyxl import load_workbook
        path_a = os.path.join(
            os.path.dirname(os.path.abspath(__file__)),
            "participant_logs", pid, f"{pid}_A.xlsx"
        )
        if not os.path.exists(path_a):
            return None, None
        wb = load_workbook(path_a, read_only=True)
        ws = wb["Summary"]
        # Header is row 1. Find most recent data row (last row with data).
        # Columns: Participant_ID(1) Scenario(2) Run_Number(3) Session_Date(4)
        #          Start_Time(5) End_Time(6) Total_Time_s(7)
        #          Human_Time_s(8) Robot_Time_s(9) Human_Wait_s(10) Robot_Wait_s(11)
        #          Planned_Optimal_s(12)
        #          Efficiency_Ratio_pct(13) Time_Sacrifice_pct(14)
        #          Human_Task_Count(15) Robot_Task_Count(16)
        #          Human_Tasks(17) Robot_Tasks(18)
        #          PSS_pct(19) Preference_Gain_pct(20) PV_pct(21)
        total_a = None; pss_a = None
        for row in ws.iter_rows(min_row=2, values_only=True):
            if row[0] is not None:  # has data
                try: total_a = float(row[6])   # Total_Time_s col index 6 (0-based)
                except: pass
                try: pss_a = float(row[18])    # PSS_pct col index 18 (0-based)
                except: pass
        wb.close()
        return total_a, pss_a
    except Exception as e:
        print(f"_get_scenario_a_baseline: {e}")
        return None, None


@app.post("/log-scenario-complete")
def log_scenario_complete(data: dict):
    """
    Called when a scenario finishes. Writes:
      1. A Summary row in participant_logs/P001/P001_<scenario>.xlsx
      2. A SCENARIO_END marker row in that same file's Events sheet
      3. Per-task preference-vs-allocation rows in Task_Preferences
      4. A matching row in the combined TaskMind_Master_Log.xlsx
    Training runs (T1/T2/T3) are intentionally skipped — no files created.
    """
    with log_lock:
        try:
            pid = data.get("participantId", "unknown")
            sc  = (data.get("scenario", "") or "").strip()

            if sc not in ALL_LOGGED_SCENARIOS:
                return {"status": "skipped", "reason": "not a valid scenario"}

            # Training runs get their own workbook
            if sc in TRAINING_SCENARIOS:
                wb, path = get_or_create_training_workbook(pid, sc)
                ws_sum = wb["Summary"]
                ws_sum.append([
                    pid,
                    sc,
                    scenario_label(sc),
                    data.get("totalTime", ""),
                    ",".join(data.get("humanTasks", [])),
                    ",".join(data.get("robotTasks", [])),
                    data.get("startTime", ""),
                    datetime.now().strftime("%H:%M:%S"),
                    "Training run",
                ])
                wb.save(path); wb.close()
                return {"status": "ok", "participantId": pid, "run": sc}

            now   = datetime.now()
            human = data.get("humanTasks", [])
            robot = data.get("robotTasks", [])
            total = data.get("totalTime", "")
            plan  = data.get("plannedMakespan", "")
            pss   = data.get("prefSatisfaction", "")
            pv    = data.get("pvScore", "")
            tviol = data.get("timeViolationPct", "")
            insp_checked = data.get("inspectionChecked", "")
            insp_fixed   = data.get("inspectionFixed", "")
            alloc_confirmed_ts  = data.get("allocationConfirmedTime", "")
            time_alloc_to_start = data.get("timeAllocToStartS", "")
            start_ts = data.get("startTime", "")
            # Actual measured durations (seconds from scenario start), not just
            # clock timestamps — when each agent's own last task finished.
            human_time_s = data.get("humanTimeS", "")
            robot_time_s = data.get("robotTimeS", "")
            # Total seconds each agent spent BLOCKED waiting on the other,
            # accumulated by the frontend over ~2s polling intervals.
            human_wait_s = data.get("humanWaitS", "")
            robot_wait_s = data.get("robotWaitS", "")

            run_number = _count_completed_scenarios(pid) + 1

            # ── 1-3. Per-scenario file ──────────────────────────────────────
            wb, path = get_or_create_scenario_workbook(pid, sc)

            # PV = avg(scores of robot tasks) / 8 × 100
            task_prefs_all = data.get("taskPreferences", [])
            robot_scores = [int(tp["score"]) for tp in task_prefs_all
                            if tp.get("assigned_to") == "Robot" and tp.get("score") != ""]
            pv_computed = round(
                (sum(robot_scores) / len(robot_scores) / 8) * 100, 1
            ) if robot_scores else 0

            # Time_Sacrifice_pct and Preference_Gain_pct:
            # Both are relative to Scenario A for this participant.
            # A is the anchor: Time_Sacrifice=0%, Preference_Gain=0%.
            # B, C, D show how much time was sacrificed and how much preference gained vs A.
            total_a, pss_a = _get_scenario_a_baseline(pid)

            if sc == "A" or total_a is None:
                time_sacrifice = 0.0
                pref_gain = 0.0
            else:
                try:
                    time_sacrifice = round(((float(total) - total_a) / total_a) * 100, 1)
                except Exception:
                    time_sacrifice = ""
                try:
                    pref_gain = round(float(pss) - float(pss_a), 1)
                except Exception:
                    pref_gain = ""

            # Efficiency_Ratio: Scenario A actual time / this scenario actual time × 100
            # A = 100% by definition. Shows how B/C/D compare to the real A run.
            # Falls back to Planned/Actual if A not yet completed.
            try:
                if sc == "A":
                    eff_ratio = 100.0
                elif total_a and total:
                    eff_ratio = round((float(total_a) / float(total)) * 100, 1)
                elif plan and total:
                    eff_ratio = round((float(plan) / float(total)) * 100, 1)
                else:
                    eff_ratio = ""
            except Exception:
                eff_ratio = ""

            ws = wb["Summary"]
            ws.append([
                pid, sc, run_number, now.strftime("%Y-%m-%d"),
                start_ts, now.strftime("%H:%M:%S"),
                total, human_time_s, robot_time_s,
                human_wait_s, robot_wait_s, plan,
                eff_ratio,
                time_sacrifice,
                len(human), len(robot),
                ", ".join(human), ", ".join(robot),
                pss, pref_gain,
                pv_computed,
                insp_checked, insp_fixed,
                "",  # Notes
            ])
            auto_width(ws)

            ev = wb["Events"]
            ev.append([
                now.strftime("%H:%M:%S"), "SCENARIO_END", "", "", "", "",
                "", total, "",
                f"PSS={pss}% | PV={pv}% | TimeViol={tviol}% | Efficiency={eff_ratio}%",
            ])

            task_prefs = data.get("taskPreferences", [])
            if task_prefs:
                tp_ws = wb["Task_Preferences"]
                for tp in task_prefs:
                    score = tp.get("score", "")
                    assigned = tp.get("assigned_to", "")
                    try:
                        s = int(score)
                        match = "MATCH" if (s >= 6 and assigned == "Human") or (s <= 5 and assigned == "Robot") else "MISMATCH"
                    except Exception:
                        match = ""
                    try:
                        s = int(score)
                        cat = "LOW" if s <= 3 else ("HIGH" if s >= 7 else "MID")
                    except Exception:
                        cat = ""
                    tp_ws.append([
                        tp.get("task_id", ""), tp.get("task_name", ""),
                        tp.get("task_type", ""), tp.get("task_complexity", ""),
                        tp.get("complexity_label", ""),
                        score, assigned, tp.get("fixed_to_human", False),
                        tp.get("time_human", ""), tp.get("time_robot", ""),
                        tp.get("actual_duration_s", ""),
                        match, cat,
                    ])
                auto_width(tp_ws)

            wb.save(path); wb.close()

            # ── 4. Combined master log across all participants ──────────────
            wbm = get_or_create_master()
            wsm = wbm["Master"]
            wsm.append([
                pid, now.strftime("%Y-%m-%d"), sc, run_number,
                start_ts, now.strftime("%H:%M:%S"),
                total, human_time_s, robot_time_s,
                human_wait_s, robot_wait_s, plan, eff_ratio, time_sacrifice,
                len(human), len(robot),
                ", ".join(human), ", ".join(robot),
                pss, pref_gain, pv_computed,
                insp_checked, insp_fixed, "",
            ])
            auto_width(wsm)

            # Per-task rows — same data as the per-participant Task_Preferences
            # sheet, duplicated here (with Participant_ID/Scenario added) so
            # "how long did each task take, and who did it" is answerable for
            # every participant from this ONE file, without opening 25+ others.
            if task_prefs_all:
                td_ws = wbm["Task_Details"]
                for tp in task_prefs_all:
                    td_ws.append([
                        pid, sc,
                        tp.get("task_id", ""), tp.get("task_name", ""),
                        tp.get("assigned_to", ""), tp.get("fixed_to_human", False),
                        tp.get("score", ""),
                        tp.get("time_human", ""), tp.get("time_robot", ""),
                        tp.get("actual_duration_s", ""),
                    ])
                auto_width(td_ws)

            wbm.save(MASTER_LOG); wbm.close()

            # ── All_Participants_Summary.xlsx — append same row ────────────────
            # This file accumulates every participant × scenario in one place
            # for easy cross-participant analysis without opening 30 files.
            wbp = get_or_create_all_participants()
            wsp = wbp.active
            wsp.append([
                pid, now.strftime("%Y-%m-%d"), sc, run_number,
                start_ts, now.strftime("%H:%M:%S"),
                total, human_time_s, robot_time_s,
                human_wait_s, robot_wait_s, plan, eff_ratio, time_sacrifice,
                len(human), len(robot),
                ", ".join(human), ", ".join(robot),
                pss, pref_gain, pv_computed,
                insp_checked, insp_fixed, "",
            ])
            auto_width(wsp)
            wbp.save(ALL_PART_LOG); wbp.close()

            print(f"✅ Logged: {pid} / Scenario {sc} (run #{run_number}) / {total}s / eff={eff_ratio}%")
            return {"status": "ok", "participantId": pid, "efficiency_ratio": eff_ratio, "run_number": run_number}
        except Exception as e:
            print(f"❌ log_scenario_complete: {e}")
            return {"status": "error", "message": str(e)}

@app.post("/generate-summary-metrics")
def generate_summary_metrics(data: dict):
    """
    Called once after all 4 scenarios complete for a participant.
    Reads each scenario's Summary sheet (P001_A.xlsx etc.) and creates
    P001_Summary_Metrics.xlsx — one row per scenario, with all 7 metrics
    plus cross-scenario derived metrics (Time_Sacrifice, Preference_Gain).

    Uses REAL execution time (Total_Time_s from each scenario), not theoretical.

    METRIC DEFINITIONS (written as a header in the Excel):
    ─────────────────────────────────────────────────────────────────────
    Total_Time_s       : Wall clock from Start to Finish button (seconds).
                         This is the real time the participant took.

    Efficiency_Ratio   : Total_Time_A / Total_Time_this × 100 (%).
                         A = 100% by definition (it IS the reference).
                         B/C/D = how much of Scenario A's speed was kept.
                         Falls back to Planned_Optimal / Total_Time only if
                         Scenario A hasn't been completed yet this session.
                         Lower = more time was spent (due to preference or waits).
                         Like asking "how close to your own Scenario A pace were you?"

    Time_Sacrifice     : (Total_Time_this - Total_Time_A) / Total_Time_A × 100 (%).
                         How much EXTRA TIME did this scenario take vs Scenario A?
                         A = 0% by definition (it IS the reference).
                         B, C, D show the real cost of respecting preferences.
                         Uses real execution times, not theoretical optimums.

    PSS                : Preference Satisfaction Score (%).
                         = sum(scores of human tasks) / sum(all scores) × 100.
                         Scores are 0-8. Higher = human kept more preferred tasks.
                         Like asking "of everything you wanted, how much did you get?"

    Preference_Gain    : PSS_this - PSS_A (percentage points).
                         How much MORE preference satisfaction did you get vs A?
                         A = 0pp by definition. B, C, D show the preference improvement.
                         Tells you: "was the time sacrifice worth the preference gain?"

    PV                 : Preference Violation Score (%).
                         = avg(scores of robot tasks) / 8 × 100.
                         Low = robot got only low-scored (unwanted) tasks. Good.
                         High = robot took tasks the human wanted. Violation.
                         Like asking "did the robot respect what you wanted to keep?"

    Human_Task_Count   : Number of flexible tasks assigned to human.
    Robot_Task_Count   : Number of flexible tasks assigned to robot.
    Inspection_Fixed   : How many inspection items needed correction.
    ─────────────────────────────────────────────────────────────────────
    """
    from openpyxl import Workbook, load_workbook
    pid = data.get("participantId", "unknown")

    with log_lock:
        try:
            log_dir = os.path.join(
                os.path.dirname(os.path.abspath(__file__)),
                "participant_logs", pid
            )

            # ── Read per-scenario values from each scenario's Summary sheet ──
            scenario_data = {}
            for sc in ["A", "B", "C", "D"]:
                path_sc = os.path.join(log_dir, f"{pid}_{sc}.xlsx")
                if not os.path.exists(path_sc):
                    continue
                try:
                    wb_sc = load_workbook(path_sc, read_only=True)
                    ws_sc = wb_sc["Summary"]
                    # Read last data row (most recent run of this scenario)
                    last_row = None
                    for row in ws_sc.iter_rows(min_row=2, values_only=True):
                        if row[0] is not None:
                            last_row = row
                    wb_sc.close()
                    if last_row:
                        # Map columns by position (matches SUMMARY_COLS order):
                        # 0:PID 1:Scenario 2:Run 3:Date 4:Start 5:End
                        # 6:Total_Time_s 7:Human_Time_s 8:Robot_Time_s
                        # 9:Human_Wait_s 10:Robot_Wait_s 11:Planned_Optimal_s
                        # 12:Efficiency_Ratio_pct 13:Time_Sacrifice_pct
                        # 14:Human_Count 15:Robot_Count
                        # 16:Human_Tasks 17:Robot_Tasks 18:PSS_pct 19:Preference_Gain_pct
                        # 20:PV_pct 21:Inspection_Checked 22:Inspection_Fixed 23:Notes
                        scenario_data[sc] = {
                            "total_time":    last_row[6],
                            "human_time":    last_row[7],
                            "robot_time":    last_row[8],
                            "human_wait":    last_row[9],
                            "robot_wait":    last_row[10],
                            "planned_opt":   last_row[11],
                            "efficiency":    last_row[12],
                            "pss":           last_row[18],
                            "pv":            last_row[20],
                            "human_count":   last_row[14],
                            "robot_count":   last_row[15],
                            "insp_checked":  last_row[21],
                            "insp_fixed":    last_row[22],
                        }
                except Exception as e:
                    print(f"Could not read {sc} data: {e}")

            if not scenario_data:
                return {"status": "error", "message": "No scenario data found"}

            # ── Compute cross-scenario derived metrics using REAL execution times ──
            total_a = scenario_data.get("A", {}).get("total_time")
            pss_a   = scenario_data.get("A", {}).get("pss")

            for sc, d in scenario_data.items():
                # Time_Sacrifice: real extra time vs Scenario A
                if sc == "A" or total_a is None:
                    d["time_sacrifice"] = 0.0
                else:
                    try:
                        d["time_sacrifice"] = round(
                            ((float(d["total_time"]) - float(total_a)) / float(total_a)) * 100, 1
                        )
                    except Exception:
                        d["time_sacrifice"] = ""

                # Preference_Gain: PSS improvement vs Scenario A
                if sc == "A" or pss_a is None:
                    d["pref_gain"] = 0.0
                else:
                    try:
                        d["pref_gain"] = round(float(d["pss"]) - float(pss_a), 1)
                    except Exception:
                        d["pref_gain"] = ""

            # ── Build the summary workbook ────────────────────────────────────
            wb = Workbook()

            # ── Sheet 1: Metric definitions (explanation sheet) ───────────────
            ws_def = wb.active
            ws_def.title = "Metric_Definitions"
            definitions = [
                ["Metric", "Formula", "What it answers", "Expected pattern A→D"],
                ["Total_Time_s",
                 "Wall clock: Start → Finish (seconds)",
                 "How long did the scenario actually take?",
                 "A ≤ B ≤ C ≤ D  (A fastest, D slowest)"],
                ["Efficiency_Ratio_pct",
                 "Total_Time_A / Total_Time_this × 100",
                 "How much of Scenario A's speed did we keep? A=100% by definition.",
                 "A(100%) > B > C > D"],
                ["Time_Sacrifice_pct",
                 "(Total_Time - Total_Time_A) / Total_Time_A × 100",
                 "How much extra time did this scenario cost vs Scenario A? 0% for A.",
                 "A=0% < B < C < D"],
                ["PSS_pct",
                 "sum(scores of human tasks) / sum(all scores) × 100",
                 "What % of total preference value did the human keep? Scores 0-8, used twice.",
                 "A < B < C < D  (D=100% by design)"],
                ["Preference_Gain_pct",
                 "PSS_this - PSS_A  (percentage points)",
                 "How much more preference satisfaction vs pure speed? 0pp for A.",
                 "A=0pp < B < C < D"],
                ["PV_pct",
                 "avg(robot task scores) / 8 × 100",
                 "Did robot take tasks the human wanted? Low=good, High=violation.",
                 "A > B > C > D  (D lowest = least violation)"],
                ["Human_Task_Count", "Count of flexible tasks → Human", "Workload split", "Varies"],
                ["Robot_Task_Count", "Count of flexible tasks → Robot", "Robot workload", "Varies"],
                ["Inspection_Fixed", "Items marked Fix in inspection popups", "Error rate proxy", "Varies"],
            ]
            for r in definitions:
                ws_def.append(r)
            style_header(ws_def, "1B4F8C")
            for col in ws_def.columns:
                ws_def.column_dimensions[col[0].column_letter].width = 40
            ws_def.column_dimensions["A"].width = 22

            # ── Sheet 2: Scenario comparison (main results) ───────────────────
            ws_comp = wb.create_sheet("Scenario_Comparison")
            comp_header = [
                "Scenario", "Total_Time_s", "Efficiency_Ratio_pct",
                "Time_Sacrifice_pct", "PSS_pct", "Preference_Gain_pct", "PV_pct",
                "Human_Task_Count", "Robot_Task_Count",
                "Inspection_Checked", "Inspection_Fixed",
            ]
            ws_comp.append(comp_header)
            style_header(ws_comp, "1B4F8C")

            for sc in ["A", "B", "C", "D"]:
                if sc not in scenario_data:
                    ws_comp.append([sc] + ["—"] * (len(comp_header)-1))
                    continue
                d = scenario_data[sc]
                ws_comp.append([
                    sc,
                    d.get("total_time", ""),
                    d.get("efficiency", ""),
                    d.get("time_sacrifice", ""),
                    d.get("pss", ""),
                    d.get("pref_gain", ""),
                    d.get("pv", ""),
                    d.get("human_count", ""),
                    d.get("robot_count", ""),
                    d.get("insp_checked", ""),
                    d.get("insp_fixed", ""),
                ])
            auto_width(ws_comp)

            # ── Sheet 3: Tradeoff table — the key thesis table ────────────────
            ws_trade = wb.create_sheet("Tradeoff_Analysis")
            ws_trade.append([
                "Scenario",
                "Extra_Time_vs_A_s",        # absolute seconds lost vs A
                "Time_Sacrifice_pct",       # % extra time vs A
                "Preference_Gain_pct",      # % PSS improvement vs A
                "Tradeoff_Ratio",           # Preference_Gain / Time_Sacrifice
                                            # High = good deal (much pref gain per time unit)
                "PV_pct",
                "Interpretation",
            ])
            style_header(ws_trade, "1A6B5A")
            for sc in ["A", "B", "C", "D"]:
                if sc not in scenario_data:
                    continue
                d = scenario_data[sc]
                try:
                    extra_s = round(float(d.get("total_time",0)) - float(total_a or 0), 1)
                except Exception:
                    extra_s = ""
                ts = d.get("time_sacrifice", 0) or 0
                pg = d.get("pref_gain", 0) or 0
                try:
                    ratio = round(float(pg) / float(ts), 2) if float(ts) > 0 else "∞"
                except Exception:
                    ratio = ""

                if sc == "A":
                    interp = "Baseline — pure speed, preference ignored"
                elif sc == "B":
                    interp = f"+{ts}% time → +{pg}pp preference. Moderate tradeoff."
                elif sc == "C":
                    interp = f"+{ts}% time → +{pg}pp preference. Stronger preference focus."
                else:
                    interp = f"+{ts}% time → +{pg}pp preference. Pure preference threshold (0-3 → robot)."

                ws_trade.append([sc, extra_s, ts, pg, ratio, d.get("pv",""), interp])
            auto_width(ws_trade)

            # ── Save ─────────────────────────────────────────────────────────
            out_path = os.path.join(log_dir, f"{pid}_Summary_Metrics.xlsx")
            wb.save(out_path)
            wb.close()

            print(f"✅ Summary metrics saved: {out_path}")
            return {
                "status": "ok",
                "participantId": pid,
                "file": f"{pid}_Summary_Metrics.xlsx",
                "scenarios_included": list(scenario_data.keys()),
            }

        except Exception as e:
            print(f"❌ generate-summary-metrics: {e}")
            return {"status": "error", "message": str(e)}


@app.get("/download-master-log")
def download_master_log():
    from fastapi.responses import FileResponse
    if not os.path.exists(MASTER_LOG):
        raise HTTPException(status_code=404, detail="Master log not found")
    return FileResponse(MASTER_LOG, filename="TaskMind_Master_Log.xlsx",
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")

@app.get("/download-participant-log/{pid}/{scenario}")
def download_participant_scenario_log(pid: str, scenario: str):
    """Download a single scenario's log file, e.g. /download-participant-log/P001/A"""
    from fastapi.responses import FileResponse
    path = scenario_file_path(pid, scenario.upper())
    if not os.path.exists(path):
        raise HTTPException(status_code=404, detail=f"No log for {pid} scenario {scenario}")
    return FileResponse(path, filename=f"{pid}_{scenario.upper()}.xlsx",
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")

@app.get("/download-participant-folder/{pid}")
def download_participant_folder(pid: str):
    """Zip and download the entire participant folder."""
    import zipfile, io
    from fastapi.responses import StreamingResponse
    folder = os.path.join(INDIVIDUAL_DIR, pid)
    if not os.path.exists(folder):
        raise HTTPException(status_code=404, detail=f"No folder for {pid}")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for fn in os.listdir(folder):
            zf.write(os.path.join(folder, fn), fn)
    buf.seek(0)
    return StreamingResponse(buf,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename={pid}_logs.zip"})

@app.get("/list-participants")
def list_participants():
    """List all participant IDs that have a folder (participant_logs/P001/ etc.)."""
    if not os.path.exists(INDIVIDUAL_DIR):
        return {"participants": [], "count": 0}
    dirs = sorted([d for d in os.listdir(INDIVIDUAL_DIR)
                   if os.path.isdir(os.path.join(INDIVIDUAL_DIR, d)) and d.startswith("P")])
    return {"participants": dirs, "count": len(dirs)}

@app.post("/save-participant-order")
def save_participant_order(data: dict):
    """Save participant block order to Excel file"""
    from openpyxl import Workbook, load_workbook
    
    try:
        participant_id = data.get("participantId")
        block_order = data.get("blockOrder", [])
        task_mode = data.get("taskMode", "")
        
        # Debug logging
        print(f"🔍 Backend received save request:")
        print(f"   Participant ID: {participant_id}")
        print(f"   Task mode: {task_mode}")
        print(f"   Number of blocks: {len(block_order)}")
        print(f"   Block order received: {[b.get('name', '') for b in block_order]}")
        
        # Only save if it's yellow mode
        if task_mode != "First: Yellow":
            return {"status": "skipped", "reason": "Not yellow mode"}
        
        filename = "Participant_order.xlsx"
        
        # Create file if it doesn't exist
        if not os.path.exists(filename):
            wb = Workbook()
            ws = wb.active
            ws.append(["Participant ID", "Mode"] + [f"Block_{i+1}" for i in range(8)])  # Support up to 8 blocks
            wb.save(filename)
            wb.close()
        
        # Open existing file
        wb = load_workbook(filename)
        ws = wb.active
        
        # Create row data: participant ID + mode + block names
        row_data = [participant_id, "Yellow"]  # Add "Yellow" mode in second column
        for block in block_order:
            row_data.append(block.get("name", ""))
        
        # Pad with empty cells if needed
        while len(row_data) < 10:  # 1 for participant ID + 1 for mode + 8 for blocks
            row_data.append("")
        
        print(f"🔍 Row data being written to Excel: {row_data}")
        
        ws.append(row_data)
        wb.save(filename)
        wb.close()
        
        print(f"✅ Saved participant block order for {participant_id}: {[b.get('name', '') for b in block_order]}")
        return {"status": "saved", "participant_id": participant_id, "block_count": len(block_order)}
        
    except Exception as e:
        print(f"❌ Error saving participant block order: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to save participant block order: {e}")

@app.get("/get-most-recent-participant")
def get_most_recent_participant():
    """Get the most recent participant ID from the Participant_order.xlsx file"""
    from openpyxl import load_workbook
    
    try:
        filename = "Participant_order.xlsx"
        
        if not os.path.exists(filename):
            raise HTTPException(status_code=404, detail="Participant order file not found")
        
        # Open existing file
        wb = load_workbook(filename)
        ws = wb.active
        
        # Find the last row with data (most recent participant)
        last_row = ws.max_row
        while last_row > 1:  # Skip header row
            participant_id = ws.cell(row=last_row, column=1).value
            if participant_id and str(participant_id).strip():
                wb.close()
                return {"participant_id": str(participant_id).strip()}
            last_row -= 1
        
        wb.close()
        raise HTTPException(status_code=404, detail="No participant data found")
        
    except HTTPException:
        raise
    except Exception as e:
        print(f"❌ Error getting most recent participant: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to get most recent participant: {e}")

@app.get("/load-participant-order/{participant_id}")
def load_participant_order(participant_id: str):
    """Load participant block order from Excel file - finds the last Yellow mode row"""
    from openpyxl import load_workbook
    
    try:
        filename = "Participant_order.xlsx"
        
        print(f"🔍 Loading block order from last Yellow mode row (ignoring participant_id: {participant_id})")
        print(f"🔍 Looking for file: {filename}")
        
        if not os.path.exists(filename):
            print(f"❌ File not found: {filename}")
            raise HTTPException(status_code=404, detail="Participant order file not found")
        
        # Open existing file
        wb = load_workbook(filename)
        ws = wb.active
        
        print(f"🔍 Excel file opened, max row: {ws.max_row}, max column: {ws.max_column}")
        
        # Find the last row with "Yellow" mode in the second column
        participant_row = None
        for row_num in range(ws.max_row, 1, -1):  # Start from last row and go backwards, skip header
            row = list(ws.iter_rows(min_row=row_num, max_row=row_num, values_only=True))[0]
            print(f"🔍 Checking row {row_num}: {row}")
            
            # Check if the second column (index 1) contains "Yellow"
            if len(row) > 1 and row[1] == "Yellow":
                participant_row = row
                print(f"✅ Found Yellow mode row: {participant_row}")
                break
        
        if participant_row is None:
            print(f"❌ No Yellow mode row found in Excel file")
            raise HTTPException(status_code=404, detail="No Yellow mode data found")
        
        # Extract block names (skip first two columns: participant ID and mode)
        block_names = []
        print(f"🔍 Extracting block names from row: {participant_row}")
        for i in range(2, len(participant_row)):  # Start from index 2 to skip participant ID and mode
            cell_value = participant_row[i]
            print(f"🔍 Column {i}: '{cell_value}'")
            if cell_value and str(cell_value).strip():  # Check if cell is not empty
                block_names.append(str(cell_value).strip())
            else:
                print(f"🔍 Empty cell at column {i}, stopping extraction")
                break  # Stop at first empty cell
        
        wb.close()
        
        print(f"✅ Loaded block order from Yellow mode: {block_names}")
        return {"status": "loaded", "participant_id": participant_id, "block_order": block_names}
        
    except HTTPException:
        raise
    except Exception as e:
        print(f"❌ Error loading participant block order: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to load participant block order: {e}")

@app.post("/robot/set_mode")
async def set_robot_mode(mode: str = Body(..., embed=True)):
    if mode.lower() == "orange":
        robot_executor.orange_mode = True
        print("🟠 Robot mode set to ORANGE")
    else:
        robot_executor.orange_mode = False
        print("🟡 Robot mode set to YELLOW")
    return {"status": "success", "orange_mode": robot_executor.orange_mode}



@app.post("/robot/start")
async def start_robot_tasks(request: Request):
    data = await request.json()
    tasks = data.get("tasks", [])
    robot_tasks = [t for t in tasks if t.get("assignedTo") == "Robot"]

    print(f"🔍 Debug - Starting robot tasks")
    print(f"🔍 Debug - Total tasks received: {len(tasks)}")
    print(f"🔍 Debug - Robot tasks found: {len(robot_tasks)}")
    print(f"🔍 Debug - Robot tasks: {[t.get('name', 'Unknown') for t in robot_tasks]}")
    print(f"🔍 Debug - Robot codes: {[t.get('RobotCode', 'Unknown') for t in robot_tasks]}")

    for task in robot_tasks:
        robot_executor.add_task(task["RobotCode"])

    # Start processing tasks (this will begin dependency checking and execution)
    robot_executor.start_processing()

    return {"status": "success", "queued_tasks": [t["RobotCode"] for t in robot_tasks]}


@app.get("/robot/all_completed")
async def robot_all_completed():
    return {"all_completed": robot_executor.all_tasks_completed}

@app.post("/robot/initialize")
async def initialize_robot(request: Request):
    """
    Initialize robot based on Task Step setting:
    - First: Yellow: Base: -79.98, Shoulder: -91.20, Elbow: -87.97, Wrist 1: -91.69, Wrist2: 84.67, Wrist 3: 815.51
    - Second: Orange: Base: -269.66, Shoulder: -91.23, Elbow: -90.28, Wrist 1: -86.09, Wrist2: 92.69, Wrist 3: 808.82
    """
    try:
        # Get the request data to check taskMode
        data = await request.json()
        task_mode = data.get("taskMode", "")

        print(f"🔍 Debug - Task Mode from frontend: {task_mode}")

        # ── INIT METHOD: set USE_URP = True to run start_action.urp from pendant
        #                set USE_URP = False to use hardcoded joint angles below
        USE_URP = True   # ← change to False once joint angles are confirmed

        from urp_trigger import trigger_urp_program, send_joint_positions_improved,             send_joint_positions_urbasic, send_joint_positions_urbasic_simple,             activate_gripper, test_robot_connection_detailed, check_robot_state, ROBOT_IP

        if not test_robot_connection_detailed():
            return {"status": "error", "message": f"Robot connection test failed at {ROBOT_IP}."}

        check_robot_state()

        if USE_URP:
            # ── Option 1: run Klea/start_action.urp from the pendant ──────────
            # Requires: /programs/Klea/start_action.urp exists on pendant
            print("▶️ Running Klea/start_action.urp ...")
            success = trigger_urp_program("start_action")
            if not success:
                return {"status": "error", "message": "Failed to run start_action.urp"}
            print("✅ Robot at start position via start_action.urp")
            return {"status": "success", "task_type": "start_action", "program": "Klea/start_action.urp"}

        else:
            # ── Option 2: send joint angles directly ──────────────────────────
            # Klea's init position (Base, Shoulder, Elbow, Wrist1, Wrist2, Wrist3)
            joint_positions = [-108.35, -137.28, 138.18, -91.52, -88.47, -22.82]
            task_type = "klea_init"

            print(f"🔧 Moving to joint angles: {joint_positions}")
            success = send_joint_positions_urbasic(joint_positions)
            if not success:
                success = send_joint_positions_urbasic_simple(joint_positions)
            if not success:
                success = send_joint_positions_improved(joint_positions)
            if not success:
                return {"status": "error", "message": "All movement methods failed."}

            gripper_success = activate_gripper()
            print(f"✅ Robot initialized: {joint_positions}")
            return {"status": "success", "task_type": task_type,
                    "joint_positions": joint_positions, "gripper_activated": gripper_success}
        
    except Exception as e:
        print(f"❌ Initialize robot failed: {e}")
        return {"status": "error", "message": str(e)}