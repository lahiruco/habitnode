const DEFAULT_HABITS = [
    { Name: "Deep Work", R: 0, G: 150, B: 255, Progress: 80 },
    { Name: "Exercise", R: 255, G: 50, B: 0, Progress: 40 },
    { Name: "Reading", R: 100, G: 0, B: 200, Progress: 60 },
    { Name: "Meditation", R: 0, G: 255, B: 100, Progress: 100 }
];

const DEFAULT_SCHEDULE = [
    { StartHour: 8, EndHour: 12, HabitIndex: 0 },
    { StartHour: 17, EndHour: 18, HabitIndex: 1 },
    { StartHour: 20, EndHour: 21, HabitIndex: 2 },
    { StartHour: 21, EndHour: 23, HabitIndex: 3 }
];

let currentUser = null;
let currentHabits = [];
let currentSchedule = [];
let realtimeInterval = null;

// --- DOM Elements ---
const loginModal = document.getElementById('login-modal');
const usernameInput = document.getElementById('username-input');
const loginBtn = document.getElementById('login-btn');

const settingsModal = document.getElementById('settings-modal');
const openSettingsBtn = document.getElementById('open-settings-btn');
const closeSettingsBtn = document.getElementById('close-settings-btn');
const logoutBtn = document.getElementById('logout-btn');
const saveSettingsBtn = document.getElementById('save-settings-btn');
const userGreeting = document.getElementById('user-greeting');
const currentUsernameSpan = document.getElementById('current-username');

const addHabitBtn = document.getElementById('add-habit-btn');
const addScheduleBtn = document.getElementById('add-schedule-btn');
const habitsEditorList = document.getElementById('habits-editor-list');
const scheduleEditorList = document.getElementById('schedule-editor-list');

// --- Helpers ---
function rgbToHex(r, g, b) {
    return "#" + (1 << 24 | r << 16 | g << 8 | b).toString(16).slice(1);
}

function hexToRgb(hex) {
    let bigint = parseInt(hex.slice(1), 16);
    return {
        r: (bigint >> 16) & 255,
        g: (bigint >> 8) & 255,
        b: bigint & 255
    };
}

// --- Data Persistence ---
function loadUserData(username) {
    const dataStr = localStorage.getItem(`habitnode_${username}`);
    if (dataStr) {
        const data = JSON.parse(dataStr);
        currentHabits = data.habits || [];
        currentSchedule = data.schedule || [];
    } else {
        // First time login
        currentHabits = JSON.parse(JSON.stringify(DEFAULT_HABITS));
        currentSchedule = JSON.parse(JSON.stringify(DEFAULT_SCHEDULE));
        saveUserData(username);
    }
}

function saveUserData(username) {
    const data = {
        habits: currentHabits,
        schedule: currentSchedule
    };
    localStorage.setItem(`habitnode_${username}`, JSON.stringify(data));
}

// --- Auth Flow ---
function initAuth() {
    const savedSession = localStorage.getItem('habitnode_session');
    if (savedSession) {
        handleLogin(savedSession);
    } else {
        showLogin();
    }

    loginBtn.addEventListener('click', () => {
        const name = usernameInput.value.trim();
        if (name) handleLogin(name);
    });

    usernameInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
            const name = usernameInput.value.trim();
            if (name) handleLogin(name);
        }
    });

    logoutBtn.addEventListener('click', handleLogout);
}

function showLogin() {
    loginModal.classList.add('active');
    userGreeting.style.display = 'none';
    openSettingsBtn.style.display = 'none';
    logoutBtn.style.display = 'none';
    usernameInput.value = '';
    usernameInput.focus();
    if (realtimeInterval) clearInterval(realtimeInterval);
    clearDashboard();
}

function handleLogin(username) {
    currentUser = username;
    localStorage.setItem('habitnode_session', username);
    loginModal.classList.remove('active');

    currentUsernameSpan.textContent = currentUser;
    userGreeting.style.display = 'block';
    openSettingsBtn.style.display = 'block';
    logoutBtn.style.display = 'block';

    loadUserData(currentUser);
    initDashboard();
}

function handleLogout() {
    currentUser = null;
    localStorage.removeItem('habitnode_session');
    showLogin();
}

// --- Settings Editor UI ---
function openSettings() {
    populateHabitsEditor();
    populateScheduleEditor();
    settingsModal.classList.add('active');
}

function closeSettings() {
    settingsModal.classList.remove('active');
}

function populateHabitsEditor() {
    habitsEditorList.innerHTML = '';
    currentHabits.forEach((habit, index) => {
        const item = document.createElement('div');
        item.className = 'editor-item habit-editor-item';
        item.dataset.index = index;

        const colorHex = rgbToHex(habit.R, habit.G, habit.B);

        item.innerHTML = `
            <input type="text" class="habit-name-input" value="${habit.Name}" placeholder="Habit Name" style="flex: 1;">
            <input type="color" class="color-picker habit-color-input" value="${colorHex}">
            <div class="range-wrap">
                <div class="range-label"><span>Progress</span><span class="progress-val-label">${habit.Progress}%</span></div>
                <input type="range" class="habit-progress-input" min="0" max="100" value="${habit.Progress}">
            </div>
            <button class="delete-btn delete-habit-btn" title="Delete Habit">&times;</button>
        `;

        // Update label on range scroll
        const range = item.querySelector('.habit-progress-input');
        const label = item.querySelector('.progress-val-label');
        range.addEventListener('input', (e) => {
            label.textContent = `${e.target.value}%`;
        });

        item.querySelector('.delete-habit-btn').addEventListener('click', () => {
            item.remove();
        });

        habitsEditorList.appendChild(item);
    });
}

function populateScheduleEditor() {
    scheduleEditorList.innerHTML = '';
    currentSchedule.forEach((block, index) => {
        addScheduleItemToDOM(block);
    });
}

function addScheduleItemToDOM(block = { StartHour: 0, EndHour: 1, HabitIndex: 0 }) {
    const item = document.createElement('div');
    item.className = 'editor-item schedule-editor-item';

    let habitOptions = currentHabits.map((h, i) =>
        `<option value="${i}" ${block.HabitIndex === i ? 'selected' : ''}>${h.Name}</option>`
    ).join('');

    // If there are no habits, provide a fallback
    if (currentHabits.length === 0) {
        habitOptions = `<option value="-1">No Habits</option>`;
    }

    item.innerHTML = `
        <select class="schedule-habit-select" style="flex: 1;">
            ${habitOptions}
        </select>
        <div class="time-selects">
            <input type="number" class="start-hour-input" min="0" max="23" value="${block.StartHour}" style="width: 70px;">
            <span>:00</span>
            <span style="margin: 0 10px; color: var(--text-muted)">to</span>
            <input type="number" class="end-hour-input" min="0" max="24" value="${block.EndHour}" style="width: 70px;">
            <span>:00</span>
        </div>
        <button class="delete-btn delete-schedule-btn" title="Delete Schedule">&times;</button>
    `;

    item.querySelector('.delete-schedule-btn').addEventListener('click', () => {
        item.remove();
    });

    scheduleEditorList.appendChild(item);
}

// --- Save & Sync Logic ---
function saveSettings() {
    // 1. Rebuild Habits Array from DOM
    const newHabits = [];
    document.querySelectorAll('.habit-editor-item').forEach(item => {
        const name = item.querySelector('.habit-name-input').value;
        const colorHex = item.querySelector('.habit-color-input').value;
        const progress = parseInt(item.querySelector('.habit-progress-input').value);

        const rgb = hexToRgb(colorHex);
        newHabits.push({
            Name: name || "Unnamed Habit",
            R: rgb.r, G: rgb.g, B: rgb.b,
            Progress: progress
        });
    });
    currentHabits = newHabits;

    // 2. Rebuild Schedule Array from DOM
    const newSchedule = [];
    document.querySelectorAll('.schedule-editor-item').forEach(item => {
        const habitIndex = parseInt(item.querySelector('.schedule-habit-select').value);
        let startHour = parseInt(item.querySelector('.start-hour-input').value);
        let endHour = parseInt(item.querySelector('.end-hour-input').value);

        if (startHour < 0) startHour = 0;
        if (startHour > 23) startHour = 23;
        if (endHour < 1) endHour = 1;
        if (endHour > 24) endHour = 24;
        if (startHour >= endHour) endHour = startHour + 1; // Validate
        if (habitIndex >= 0 && habitIndex < currentHabits.length) {
            newSchedule.push({
                StartHour: startHour,
                EndHour: endHour,
                HabitIndex: habitIndex
            });
        }
    });
    currentSchedule = newSchedule;

    // 3. Save, Close, and Refresh
    saveUserData(currentUser);
    closeSettings();
    initDashboard(); // Re-render the main UI
}


// --- Main Dashboard Rendering logic ---
function clearDashboard() {
    document.getElementById("schedule-list").innerHTML = '';
    const matrixGrid = document.getElementById("matrix-grid");
    if (matrixGrid) matrixGrid.innerHTML = '';
    if (realtimeInterval) clearInterval(realtimeInterval);

    document.documentElement.style.setProperty("--active-color", "#2a2a30");
    document.getElementById("active-name").textContent = "Habitnode V1";
    document.getElementById("progress-value").textContent = "0";
    document.getElementById("progress-circle").setAttribute("stroke", "#333");
}

function initDashboard() {
    const scheduleList = document.getElementById("schedule-list");
    scheduleList.innerHTML = '';

    currentSchedule.forEach(block => {
        const habit = currentHabits[block.HabitIndex];
        if (!habit) return; // safety

        const colorHex = rgbToHex(habit.R, habit.G, habit.B);

        const li = document.createElement("li");
        li.className = "schedule-item";
        li.style.setProperty("--item-color", colorHex);

        const startTime = block.StartHour.toString().padStart(2, '0') + ":00";
        const endTime = block.EndHour.toString().padStart(2, '0') + ":00";

        li.innerHTML = `
            <div class="schedule-time">${startTime} - ${endTime}</div>
            <div class="schedule-name">${habit.Name}</div>
            <div class="schedule-dot" style="background: ${colorHex};"></div>
        `;

        li.dataset.startIndex = block.StartHour;
        li.dataset.endIndex = block.EndHour;

        scheduleList.appendChild(li);
    });

    const matrixGrid = document.getElementById("matrix-grid");
    matrixGrid.innerHTML = '';
    for (let i = 0; i < 16; i++) {
        const led = document.createElement("div");
        led.className = "led";
        led.id = `led-${i}`;
        if (i > 0) led.classList.add("history");
        matrixGrid.appendChild(led);
    }

    if (realtimeInterval) clearInterval(realtimeInterval);
    updateRealtime();
    realtimeInterval = setInterval(updateRealtime, 1000);
}

function updateRealtime() {
    if (!currentUser) return; // Prevent updates if logged out

    const now = new Date();
    const hours = now.getHours();
    const minutes = now.getMinutes().toString().padStart(2, '0');
    const seconds = now.getSeconds().toString().padStart(2, '0');

    document.getElementById("time-display").textContent = `${hours.toString().padStart(2, '0')}:${minutes}:${seconds}`;

    let activeHabit = null;

    for (let i = 0; i < currentSchedule.length; i++) {
        if (hours >= currentSchedule[i].StartHour && hours < currentSchedule[i].EndHour) {
            activeHabit = currentHabits[currentSchedule[i].HabitIndex];
            break;
        }
    }

    const root = document.documentElement;
    const progressCircle = document.getElementById("progress-circle");
    const progressValue = document.getElementById("progress-value");
    const activeName = document.getElementById("active-name");
    const mainLed = document.getElementById("led-0");

    if (activeHabit) {
        const colorHex = rgbToHex(activeHabit.R, activeHabit.G, activeHabit.B);

        root.style.setProperty("--active-color", colorHex);
        activeName.textContent = activeHabit.Name;

        if (progressValue.textContent !== activeHabit.Progress.toString()) {
            progressValue.textContent = activeHabit.Progress;
        }

        const circumference = 879.6;
        const offset = circumference - (activeHabit.Progress / 100) * circumference;
        progressCircle.setAttribute("stroke-dashoffset", offset);
        progressCircle.setAttribute("stroke", colorHex);

        if (mainLed) {
            mainLed.classList.add("active");
            mainLed.style.setProperty("--active-color", colorHex);
        }

        document.querySelectorAll(".schedule-item").forEach(item => {
            const start = parseInt(item.dataset.startIndex);
            const end = parseInt(item.dataset.endIndex);
            if (hours >= start && hours < end) {
                item.classList.add("current");
            } else {
                item.classList.remove("current");
            }
        });

    } else {
        root.style.setProperty("--active-color", "#2a2a30");
        activeName.textContent = "Off-Peak";
        progressValue.textContent = "0";
        progressCircle.setAttribute("stroke-dashoffset", 879.6);
        progressCircle.setAttribute("stroke", "#333");

        if (mainLed) {
            mainLed.classList.remove("active");
            mainLed.style.removeProperty("--active-color");
        }

        document.querySelectorAll(".schedule-item").forEach(item => {
            item.classList.remove("current");
        });
    }
}

// --- Event Listeners ---
document.addEventListener("DOMContentLoaded", () => {
    initAuth();

    // Modals
    openSettingsBtn.addEventListener('click', openSettings);
    closeSettingsBtn.addEventListener('click', closeSettings);
    saveSettingsBtn.addEventListener('click', saveSettings);

    // Dynamic Adds
    addHabitBtn.addEventListener('click', () => {
        // Add a blank default habit
        currentHabits.push({ Name: "New Habit", R: 100, G: 100, B: 100, Progress: 50 });
        populateHabitsEditor(); // Soft re-render the list
        // Update schedule selects to reflect new habit
        populateScheduleEditor();
    });

    addScheduleBtn.addEventListener('click', () => {
        addScheduleItemToDOM(); // Append blank schedule row
    });
});
