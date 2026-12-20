import { auth, db, rtdb } from "./firebase.js";
import {
    doc,
    getDoc,
    updateDoc,
    serverTimestamp,
    collection,
    getCountFromServer,
    query,
    orderBy,
    onSnapshot,
    enableIndexedDbPersistence
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.9.1/firebase-auth.js";
import { ref, get, runTransaction } from "https://www.gstatic.com/firebasejs/11.9.1/firebase-database.js";
import timeAr from "https://cdn.jsdelivr.net/npm/time-ar@2.1.0/+esm";

const toNameKey = name => String(name || "").normalize("NFC").trim().toLowerCase();
const buildProfileHref = (name, uid, isDuplicate) =>
    `https://0xdya.vercel.app/@${encodeURIComponent(name || "user").replace(/'/g, "%27")}${isDuplicate && uid ? `?uid=${encodeURIComponent(uid)}` : ""}`;

enableIndexedDbPersistence(db).catch((err) => {
    if (err.code == 'failed-precondition') {
        console.warn("Persistence failed: Multiple tabs open");
    } else if (err.code == 'unimplemented') {
        console.warn("Persistence not supported");
    }
});

const CACHE_KEY = "userData";
const UPDATE_INTERVAL = 10 * 60 * 1000;
const ONE_DAY = 24 * 60 * 60 * 1000;
const ROLE_LABELS = {
    user: "مستخدم",
    owner: "مالك",
    "QA-tester": "فاحص جودة",
    dev: "مطور",
    banned: "محظور"
};

let allUsers = [];
let activeRole = "all";
let searchQuery = "";

function getJoinedText(createdAt) {
    const created = createdAt ?. toDate ?. () || (createdAt instanceof Date ? createdAt : null);
    if (! created || Number.isNaN(created.getTime())) 
        return "تاريخ غير معروف";

    try {
        const time = timeAr();
        return time.getTimeAr(created, time.format.iso8601);
    } catch (error) {
        console.warn("Unable to format user creation date:", error);
        return "تاريخ غير معروف";
    }
}

function applyUserUI(photoURL, name, isLoggedIn = Boolean(photoURL || name)) {
    const container = document.getElementById("userPhotoContainer");
    if (!container) return;

    const navbars = document.querySelectorAll(".navbar");
    const navbar = navbars[1];
    if (navbar) {
        navbar.classList.toggle("nav-logged", isLoggedIn);
    }

    container.innerHTML = "";

    if (isLoggedIn) {
        const link = document.createElement("a");
        link.className = "nav-item user_photo_href";
        link.href = "/profile/";
        link.style.display = "flex";
        link.style.alignItems = "center";
        link.style.justifyContent = "center";

        const img = document.createElement("img");
        img.src = photoURL || "/img/user.jpg";
        img.alt = name || "البروفايل";
        img.style.width = "28px";
        img.style.height = "28px";
        img.style.borderRadius = "6px";
        img.style.objectFit = "cover";

        const span = document.createElement("span");
        span.className = "nav-text";
        span.textContent = "البروفايل";

        link.appendChild(img);
        link.appendChild(span);
        container.appendChild(link);
    } else {
        const link = document.createElement("a");
        link.className = "nav-item";
        link.href = "/login/";
        link.innerHTML = `
      <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
        <circle cx="12" cy="7" r="4" />
      </svg>
      <span class="nav-text">انضمام</span>
    `;
        container.appendChild(link);
    }
}

async function initVisits() {
    const visitsRef = ref(rtdb, 'visits');
    const last = localStorage.getItem('lastVisit');
    const now = Date.now();

    if (! last || now - last > ONE_DAY) {
        await runTransaction(visitsRef, (current) => (current || 0) + 1);
        localStorage.setItem('lastVisit', now);
    }
    const snapshot = await get(visitsRef);
    const count = snapshot.exists() ? snapshot.val() : 0;
    const counterEl = document.getElementById("counter");
    if (counterEl) 
        counterEl.innerText = count.toLocaleString('en-US');
    
}

async function fetchCounts() {
    try {
        const [usersSnap, commentsSnap] = await Promise.all([
            getCountFromServer(collection(db, "users")),
            getCountFromServer(collection(db, "comments"))
        ]);

        const usersCountEl = document.getElementById("users_count");
        if (usersCountEl) 
            usersCountEl.innerText = usersSnap.data().count.toLocaleString('en-US');
        

        const commentsCountEl = document.getElementById("comments_count");
        if (commentsCountEl) 
            commentsCountEl.innerText = commentsSnap.data().count.toLocaleString('en-US');
        
    } catch (error) {
        console.error("Error fetching counts:", error);
    }
}

async function fetchLastLogin(userId) {
    try {
        const userSnap = await getDoc(doc(db, "users", userId));
        if (! userSnap.exists()) 
            return;
        

        const lastLogin = userSnap.data().lastLogin;
        if (! lastLogin ?. toDate) 
            return;
        

        const loginDate = lastLogin.toDate();
        const diffSec = Math.floor((new Date() - loginDate) / 1000);
        const isOnline = diffSec < 300;

        const statusContainer = document.getElementById("lastOnlineContainer");


        if (statusContainer) {
            if (isOnline) {
                statusContainer.innerHTML = `
<div class="dot on"> </div> <p id="lastOnline" style="color:#2ecc71"> نشط الآن</p>
    `;
            } else {
                statusContainer.innerHTML = `
      نشط <span id="lastOnline"></span>
    `;

                const timeElement = document.getElementById("lastOnline");
                const updateLastOnline = () => {
                    const time = timeAr();
                    timeElement.textContent = time.getTimeAr(loginDate, time.format.iso8601);
                };

                updateLastOnline();
                setInterval(updateLastOnline, 30000);
            }
        }

    } catch (error) {
        console.error("Error fetching last login:", error);
    }
}


function escapeHtmlAttr(str = "") {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function render() {
    const usersDiv = document.getElementById("users");
    const badge = document.getElementById("countBadge");
    if (! usersDiv) 
        return;
    

    let filtered = allUsers;
    if (activeRole !== "all") 
        filtered = filtered.filter(u => (u.role || "user") === activeRole);
    
    if (searchQuery) 
        filtered = filtered.filter(u => (u.name || "").toLowerCase().includes(searchQuery));
    

    if (badge) 
        badge.textContent = filtered.length;
    

    if (! filtered.length) {
        usersDiv.innerHTML = `<div class="empty-state">
      <ion-icon name="people-outline"></ion-icon>
      لا يوجد مستخدمين
    </div>`;
        return;
    }

    const nameCounts = new Map();
    for (const u of allUsers) {
        const key = toNameKey(u.name);
        if (key) nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
    }

    usersDiv.innerHTML = filtered.map((user, i) => {
        const joinedText = getJoinedText(user.createdAt);
        const role = user.role || "user";
        const roleLabel = ROLE_LABELS[role] || role;
        const name = user.name || "بدون اسم";
        const photo = user.photo || "../img/user.jpg";
        const safeName = escapeHtmlAttr(name);
        const safeRole = escapeHtmlAttr(role);
        const safeRoleLabel = escapeHtmlAttr(roleLabel);
        const safePhoto = escapeHtmlAttr(photo);
        const isDuplicate = (nameCounts.get(toNameKey(name)) || 0) > 1;
        const profileHref = escapeHtmlAttr(buildProfileHref(name, user.uid || "", isDuplicate));
        return `
      <div class="user-card" style="animation-delay:${i * 10}ms"
           data-href="${profileHref}" tabindex="0" role="link">
        <img src="${safePhoto}" alt="${safeName}" onerror="this.src='../img/user.jpg'">
        <div class="name_and_role">
          <span>${safeName}</span>
          <div class="rotba">الرتبة: <span class="role ${safeRole}">${safeRoleLabel}</span></div>
        </div>
        <div class="joined">${joinedText}</div>
      </div>`;
    }).join("");
}

function showSkeleton() {
    const usersDiv = document.getElementById("users");
    if (!usersDiv) return;
    
    if (!usersDiv.innerHTML.trim()) {
        usersDiv.innerHTML = Array.from(
            { length: 8 },
            () => `
        <div class="skeleton-card">
          <div class="sk" style="width:42px;height:42px;border-radius:8px;flex-shrink:0"></div>
          <div style="flex:1;display:flex;flex-direction:column;gap:6px">
            <div class="sk" style="height:13px;width:${100 + Math.random() * 80 | 0}px"></div>
            <div class="sk" style="height:11px;width:70px"></div>
          </div>
        </div>`
        ).join("");
    }
}

function loadUsers() {
    const usersDiv = document.getElementById("users");
    if (!usersDiv) return;

    if (!usersDiv.dataset.boundClick) {
        usersDiv.dataset.boundClick = "1";
        usersDiv.addEventListener("click", (e) => {
            const card = e.target.closest(".user-card[data-href]");
            if (card?.dataset.href) {
                window.location.href = card.dataset.href;
            }
        });
        usersDiv.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
                const card = e.target.closest(".user-card[data-href]");
                if (card?.dataset.href) {
                    e.preventDefault();
                    window.location.href = card.dataset.href;
                }
            }
        });
    }

    showSkeleton();
    const q = query(collection(db, "users"), orderBy("createdAt", "asc"));
    onSnapshot(q, snap => {
        allUsers = snap.docs.map(d => ({ ...d.data(), uid: d.data().uid || d.id }));
        render();
    }, error => {
        console.error("Error loading users:", error);
    });
}

document.addEventListener("DOMContentLoaded", () => {
    const cached = localStorage.getItem(CACHE_KEY);
    if (cached) {
        try {
            const data = JSON.parse(cached);
            applyUserUI(data.photo, data.name, Boolean(data.name || data.uid));
        } catch (_) {}
    } else {
        applyUserUI(null, null, false);
    }

    if (document.getElementById("counter")) {
        initVisits();
    }
    if (document.getElementById("users_count") || document.getElementById("comments_count")) {
        fetchCounts();
    }
    if (document.getElementById("users")) {
        loadUsers();
    }
    if (document.getElementById("lastOnlineContainer")) {
        fetchLastLogin("X18SfoEU7JhtQC3Xsn0o9punnI23");
    }

    onAuthStateChanged(auth, async (user) => {
        if (user) {
            const now = Date.now();
            let cachedData = {};
            try {
                cachedData = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
            } catch (_) {
                cachedData = {};
            }

            const hasValidCacheForUser = cachedData.uid === user.uid && Boolean(cachedData.name);
            if (hasValidCacheForUser) {
                applyUserUI(cachedData.photo || user.photoURL, cachedData.name, true);
            } else {
                applyUserUI(user.photoURL, null, true);
            }

            if (!hasValidCacheForUser || now - (cachedData.lastUpdate || 0) > UPDATE_INTERVAL) {
                try {
                    const userRef = doc(db, "users", user.uid);
                    const userSnap = await getDoc(userRef);

                    if (userSnap.exists()) {
                        const data = userSnap.data() || {};
                        const resolvedName = data.name || null;
                        const resolvedPhoto = data.photo || user.photoURL || null;
                        const updates = {
                            lastLogin: serverTimestamp()
                        };
                        if (user.photoURL && !data.photo) {
                            updates.photo = user.photoURL;
                        }
                        await updateDoc(userRef, updates);
                        applyUserUI(resolvedPhoto, resolvedName, true);
                        if (resolvedName) {
                            localStorage.setItem(CACHE_KEY, JSON.stringify({
                                uid: user.uid,
                                photo: resolvedPhoto,
                                name: resolvedName,
                                lastUpdate: now
                            }));
                        }
                    }
                } catch (error) {
                    console.error("❌ Error updating user status:", error);
                }
            }
        } else {
            localStorage.removeItem(CACHE_KEY);
            applyUserUI(null, null, false);
        }
    });
});

document.querySelectorAll(".filter-btn").forEach(btn => {
    btn.addEventListener("click", () => {
        document.querySelectorAll(".filter-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        activeRole = btn.dataset.role;
        render();
    });
});

const searchInput = document.getElementById("searchInput");
if (searchInput) {
    searchInput.addEventListener("input", e => {
        searchQuery = e.target.value.trim().toLowerCase();
        render();
    });
}

const topBtn = document.getElementById("back_to_top");
if (topBtn) {
    window.addEventListener("scroll", () => topBtn.classList.toggle("visible", window.scrollY > 400));
    topBtn.addEventListener("click", () => window.scrollTo({top: 0, behavior: "smooth"}));
}
