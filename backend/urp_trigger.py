import socket
import time
import math

# Reverted to Zahra's original robot IP
ROBOT_IP = "192.168.1.15"
DASHBOARD_PORT = 29999
CONTROL_PORT = 30002

def send_dashboard_command(command):
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.connect((ROBOT_IP, DASHBOARD_PORT))
            time.sleep(0.05)   # TIMING: was 0.1s — welcome message arrives fast
            s.recv(1024)
            s.sendall((command + "\n").encode())
            time.sleep(0.05)   # TIMING: was 0.1s — response arrives fast
            response = s.recv(1024).decode().strip()
            print(f"Dashboard response: {response}")
            return response
    except Exception as e:
        print(f"Dashboard command failed: {e}")
        return None

def check_robot_state():
    """
    Check if robot is ready to accept commands
    """
    try:
        print(f"🔍 Checking robot state at {ROBOT_IP}:{DASHBOARD_PORT}")
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(3.0)
            s.connect((ROBOT_IP, DASHBOARD_PORT))
            time.sleep(0.1)
            
            s.sendall("robotmode\n".encode())
            time.sleep(0.1)
            response = s.recv(1024).decode().strip()
            print(f"🔍 Robot mode: {response}")
            
            s.sendall("programState\n".encode())
            time.sleep(0.1)
            response = s.recv(1024).decode().strip()
            print(f"🔍 Program state: {response}")
            
            return True
    except Exception as e:
        print(f"❌ Failed to check robot state: {e}")
        return False

def send_joint_positions_improved(joint_positions):
    """
    Send joint positions to robot with improved approach
    """
    try:
        print(f"🔧 Attempting to connect to robot at {ROBOT_IP}:{CONTROL_PORT}")
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(5.0)
            s.connect((ROBOT_IP, CONTROL_PORT))
            time.sleep(0.1)
            
            print("🔧 Checking if robot is ready...")
            
            joint_str = " ".join([f"{pos:.2f}" for pos in joint_positions])
            
            commands_to_try = [
                f"movej([{joint_str}], a=1.0, v=0.5)\n",
                f"movej([{joint_str}], a=0.5, v=0.3)\n",
                f"movej([{joint_str}])\n"
            ]
            
            for i, command in enumerate(commands_to_try):
                print(f"🔧 Trying command {i+1}: {command.strip()}")
                s.sendall(command.encode())
                time.sleep(1.0)
                
                try:
                    response = s.recv(1024)
                    if response:
                        print(f"🔧 Response to command {i+1}: {len(response)} bytes")
                        return True
                except Exception as e:
                    print(f"🔧 No response to command {i+1}: {e}")
                    continue
            
            print("❌ All movement commands failed")
            return False
            
    except socket.timeout:
        print(f"❌ Connection timeout to robot at {ROBOT_IP}:{CONTROL_PORT}")
        return False
    except ConnectionRefusedError:
        print(f"❌ Connection refused to robot at {ROBOT_IP}:{CONTROL_PORT}. Is the robot powered on and connected?")
        return False
    except Exception as e:
        print(f"❌ Failed to send joint positions: {e}")
        return False

def send_joint_positions_urbasic(joint_positions):
    """
    Send joint positions to robot using URBasic library (based on working code)
    """
    try:
        import threading
        import time
        
        print(f"🔧 Using URBasic to move robot to position: {joint_positions}")
        
        result = {"success": False, "error": None}
        
        def urbasic_operation():
            try:
                import URBasic
                import math
                
                joint_positions_rad = [math.radians(pos) for pos in joint_positions]
                
                print(f"🔧 Joint positions in radians: {joint_positions_rad}")
                
                robotModel = URBasic.robotModel.RobotModel()
                robot = URBasic.urScriptExt.UrScriptExt(host=ROBOT_IP, robotModel=robotModel)
                robot.reset_error()
                
                print('🔧 movej with joint specification')
                robot.movej(q=joint_positions_rad, a=0.4, v=0.5)
                
                print("✅ Robot movement command sent via URBasic")
                result["success"] = True
                
                robot.close()
                
            except Exception as e:
                print(f"❌ URBasic operation failed: {e}")
                result["error"] = str(e)
        
        thread = threading.Thread(target=urbasic_operation)
        thread.daemon = True
        thread.start()
        
        thread.join(timeout=15)
        
        if thread.is_alive():
            print("❌ URBasic operation timed out - robot may not be ready")
            return False
        
        return result["success"]
        
    except Exception as e:
        print(f"❌ URBasic movement failed: {e}")
        return False

def send_joint_positions_urbasic_simple(joint_positions):
    """
    Send joint positions using simple URBasic approach
    """
    try:
        import threading
        import time
        
        print(f"🔧 Using simple URBasic to move robot to position: {joint_positions}")
        
        result = {"success": False, "error": None}
        
        def urbasic_simple_operation():
            try:
                import URBasic
                import math
                
                robotModel = URBasic.robotModel.RobotModel()
                robot = URBasic.urScriptExt.UrScriptExt(host=ROBOT_IP, robotModel=robotModel)
                
                robot.reset_error()
                
                joint_positions_rad = [math.radians(pos) for pos in joint_positions]
                
                robot.movej(joint_positions_rad, acc=1.0, vel=0.5)
                
                print("✅ Robot movement command sent via simple URBasic")
                result["success"] = True
                
            except Exception as e:
                print(f"❌ Simple URBasic operation failed: {e}")
                result["error"] = str(e)
        
        thread = threading.Thread(target=urbasic_simple_operation)
        thread.daemon = True
        thread.start()
        
        thread.join(timeout=15)
        
        if thread.is_alive():
            print("❌ Simple URBasic operation timed out - robot may not be ready")
            return False
        
        return result["success"]
        
    except Exception as e:
        print(f"❌ Simple URBasic movement failed: {e}")
        return False

def activate_gripper():
    """
    Activate the gripper using robotiq_gripper library (based on working code)
    """
    try:
        import threading
        import time
        
        print("🤏 Attempting to activate gripper using robotiq_gripper...")
        
        result = {"success": False, "error": None}
        
        def gripper_operation():
            try:
                import robotiq_gripper
                
                print("🤏 Creating gripper...")
                gripper = robotiq_gripper.RobotiqGripper()
                print("🤏 Connecting to gripper...")
                gripper.connect(ROBOT_IP, 63352)
                print("🤏 Activating gripper...")
                gripper.activate()
                
                print("✅ Gripper activated successfully")
                result["success"] = True
                
            except Exception as e:
                print(f"❌ Gripper operation failed: {e}")
                result["error"] = str(e)
        
        thread = threading.Thread(target=gripper_operation)
        thread.daemon = True
        thread.start()
        
        thread.join(timeout=10)
        
        if thread.is_alive():
            print("❌ Gripper operation timed out")
            return False
        
        return result["success"]
        
    except Exception as e:
        print(f"❌ Failed to activate gripper: {e}")
        return False

def trigger_urp_program(urp_name, orange_mode=False):
    """
    Loads and runs a URP program.

    KLEA CHANGE 2: folder changed from "Zahra"/"Zahra/Orange" to "Klea".
    orange_mode parameter kept for compatibility but always uses "Klea" folder.

    KLEA CHANGE 3: grace period added after play — waits up to 2s for PLAYING
    state before returning, so robot_executor does not see false STOPPED.

    TIMING REDUCTION: reduced inter-task sleep times to cut dead time between
    consecutive robot tasks. All changes marked with TIMING below.
    """
    print(f"🔄 Loading URP program: {urp_name}")

    print("🛑 Stopping robot...")
    send_dashboard_command("stop")
    time.sleep(0.2)          # TIMING: was 0.5s — robot stops fast, 0.2s is enough

    current_state = send_dashboard_command("programState")
    print(f"📊 Current robot state: {current_state}")

    if current_state and "RUNNING" in current_state.upper():
        print("⚠️ Robot is still running, forcing stop...")
        send_dashboard_command("stop")
        time.sleep(0.5)      # TIMING: was 1.0s — keep slightly longer only on force-stop

    # KLEA CHANGE 2: always use "Klea" folder
    folder = "Klea"
    program_name = urp_name
    file_path = f"{folder}/{program_name}.urp"

    print(f"📁 Loading from: {file_path}")

    load_command = f"load {file_path}"
    print(f"🔍 Debug: Sending load command: '{load_command}'")
    response = send_dashboard_command(load_command)

    if not response:
        print(f"❌ No response when loading URP program: {file_path}")
        return False
    elif "could not understand" in response.lower():
        print(f"❌ Robot could not understand load command for: {file_path}")
        print(f"   Response: {response}")
        return False
    elif "file not found" in response.lower() or "error" in response.lower():
        print(f"❌ Failed to load URP program: {file_path}")
        print(f"   Response: {response}")
        return False

    print(f"✅ Program loaded successfully")
    time.sleep(0.3)          # TIMING: was 0.8s — load is acknowledged, 0.3s sufficient

    current_program = send_dashboard_command("get loaded program")
    print(f"🔍 Debug: Currently loaded program: {current_program}")

    print("▶️ Starting program...")
    response = send_dashboard_command("play")
    if not response or "Failed" in response or "error" in response.lower():
        print("❌ Failed to start URP program")
        print(f"   Response: {response}")
        return False

    # KLEA CHANGE 3: wait up to 2s for PLAYING state.
    # TIMING: poll every 0.15s instead of 0.3s — catches PLAYING state faster.
    deadline = time.time() + 2.0
    while time.time() < deadline:
        state = send_dashboard_command("programState")
        if state and "PLAYING" in state.upper():
            print(f"✅ URP program '{program_name}' is now PLAYING")
            return True
        time.sleep(0.15)     # TIMING: was 0.3s

    final_state = send_dashboard_command("programState")
    if final_state and "STOPPED" in final_state.upper():
        print(f"✅ URP program '{program_name}' ran and completed (instant execution)")
        return True

    print(f"✅ URP program '{program_name}' started from {folder}")
    return True

def test_robot_connection():
    """
    Test if robot is reachable via socket
    """
    try:
        print(f"🔍 Testing connection to robot at {ROBOT_IP}:{CONTROL_PORT}")
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(3.0)
            s.connect((ROBOT_IP, CONTROL_PORT))
            print(f"✅ Robot connection successful!")
            return True
    except socket.timeout:
        print(f"❌ Connection timeout to robot at {ROBOT_IP}:{CONTROL_PORT}")
        return False
    except ConnectionRefusedError:
        print(f"❌ Connection refused to robot at {ROBOT_IP}:{CONTROL_PORT}. Is the robot powered on and connected?")
        return False
    except Exception as e:
        print(f"❌ Failed to connect to robot: {e}")
        return False

def test_robot_connection_detailed():
    """
    Test both dashboard and control ports with detailed diagnostics
    """
    print(f"🔍 Detailed robot connection test for {ROBOT_IP}")
    
    try:
        print(f"  Testing dashboard port {DASHBOARD_PORT}...")
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(3.0)
            s.connect((ROBOT_IP, DASHBOARD_PORT))
            print(f"  ✅ Dashboard port {DASHBOARD_PORT} accessible")
            dashboard_ok = True
    except Exception as e:
        print(f"  ❌ Dashboard port {DASHBOARD_PORT} failed: {e}")
        dashboard_ok = False
    
    try:
        print(f"  Testing control port {CONTROL_PORT}...")
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(3.0)
            s.connect((ROBOT_IP, CONTROL_PORT))
            print(f"  ✅ Control port {CONTROL_PORT} accessible")
            control_ok = True
    except Exception as e:
        print(f"  ❌ Control port {CONTROL_PORT} failed: {e}")
        control_ok = False
    
    if dashboard_ok and control_ok:
        print("✅ Both ports accessible - robot should be ready for commands")
        return True
    elif dashboard_ok and not control_ok:
        print("⚠️ Dashboard accessible but control port blocked. Robot might need to be in the right mode.")
        return False
    elif not dashboard_ok and control_ok:
        print("⚠️ Control port accessible but dashboard blocked. Unusual configuration.")
        return False
    else:
        print("❌ Neither port accessible. Check robot power and network connection.")
        return False
