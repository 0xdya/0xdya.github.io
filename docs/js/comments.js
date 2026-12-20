import { auth, db } from "./firebase.js";
import {
    collection, addDoc, deleteDoc, doc, query,
    orderBy, serverTimestamp, onSnapshot, getDocs,
    getDoc, increment, updateDoc
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.9.1/firebase-auth.js";

const C = window.CommentsCache;
const commentForm = document.getElementById("commentForm");
const commentInput = document.getElementById("commentInput");
const commentsList = document.getElementById("commentsList");
const write_comment = document.getElementById("write_comment");
const alertBox = document.getElementById("alertBox");
const commentsLabel = document.getElementById("commentsLabel");
const currentUserAvatar = document.getElementById("currentUserAvatar");

let currentUser = null;
let currentUserData = null;
let authResolved = false;
let commentsUnsub = null;
let alertTimeout = null;
let saveCacheTimer = null;

const userCache = new Map();
const userPending = new Map();
const entriesMap = new Map();
const syncedRepliesOnLoad = new Set();

const boot = window.__commentsBootstrapped || null;
const hadCache = Boolean(boot && boot.cache);

if (boot?.cache?.users) {
    for (const [uid, data] of Object.entries(boot.cache.users)) {
        userCache.set(uid, data);
    }
}

if (boot?.sorted) {
    for (const c of boot.sorted) {
        const el = document.getElementById(`comment-wrap-${c.id}`);
        if (el) {
            entriesMap.set(c.id, {
                el,
                id: c.id,
                uid: c.uid,
                text: c.text,
                pinned: !!c.pinned,
                timestampMs: c.timestampMs ?? null,
                hasPendingTimestamp: false,
                replies: Array.isArray(c.replies) ? c.replies : []
            });
        }
    }
}

function saveCacheNow() {
    clearTimeout(saveCacheTimer);
    saveCacheTimer = null;

    const usersObj = {};
    for (const [uid, data] of userCache.entries()) {
        usersObj[uid] = data;
    }

    const commentsArr = [...entriesMap.values()]
        .sort(C.sortComments)
        .map(({ id, uid, text, pinned, timestampMs, replies }) => ({
            id,
            uid,
            text,
            pinned: !!pinned,
            timestampMs,
            replies: Array.isArray(replies) ? replies : []
        }));

    C.writeCache(usersObj, commentsArr);
}

function scheduleSaveCache() {
    clearTimeout(saveCacheTimer);
    saveCacheTimer = setTimeout(saveCacheNow, 150);
}

async function adjustCommentCount(uid, delta) {
    if (!uid) return;
    try {
        await updateDoc(doc(db, "users", uid), {
            commentCount: increment(delta)
        });
    } catch (err) {
        console.warn("Could not adjust commentCount:", err);
    }
}

function showAlert(message, error = false) {
    clearTimeout(alertTimeout);
    alertBox.innerHTML = `<div class="${error ? "alert-error" : "alert-success"}">${message}</div>`;
    alertTimeout = setTimeout(() => { alertBox.innerHTML = ""; }, 4000);
}

function syncAuthControls() {
    if (authResolved) {
        if (commentForm) {
            commentForm.style.display = currentUser ? "block" : "none";
        }
        if (write_comment) {
            write_comment.style.display = currentUser ? "none" : "block";
        }
    }

    const show = !!currentUser;
    const viewerAvatar = currentUser?.photoURL || C.DEFAULT_AVATAR;

    for (const entry of entriesMap.values()) {
        const meta = entry.el.querySelector(".comment-meta");
        if (meta) meta.style.display = show ? "" : "none";

        const deleteBtn = entry.el.querySelector(".meta-action.delete");
        if (deleteBtn) {
            const isOwner = Boolean(currentUser && (currentUser.uid === entry.uid || currentUserData?.role === "owner"));
            deleteBtn.style.display = isOwner ? "" : "none";
        }

        const formAvatar = entry.el.querySelector(".reply-form-avatar");
        if (formAvatar) formAvatar.src = viewerAvatar;

        entry.el.querySelectorAll(".delete-reply-btn").forEach(btn => {
            const replyUid = btn.dataset.uid || "";
            const isReplyOwner = Boolean(currentUser && (currentUser.uid === replyUid || currentUserData?.role === "owner"));
            btn.style.display = isReplyOwner ? "" : "none";
        });
    }

    if (!show) {
        document.querySelectorAll(".reply-form-wrap.open").forEach(f => f.classList.remove("open"));
    }
}

async function getUserData(uid, forceRefresh = false) {
    if (!uid) return { ...C.DEFAULT_USER };
    if (!forceRefresh && userCache.has(uid)) return userCache.get(uid);
    if (!forceRefresh && userPending.has(uid)) return userPending.get(uid);

    const req = (async () => {
        try {
            const snap = await getDoc(doc(db, "users", uid));
            const d = snap.exists() ? snap.data() : {};
            const data = {
                name: d.name || "user",
                photo: d.photo || d.avatar || C.DEFAULT_AVATAR,
                role: d.role || null,
                verified: d.verified || false,
                cachedAt: Date.now()
            };
            userCache.set(uid, data);
            return data;
        } catch {
            return userCache.get(uid) || { ...C.DEFAULT_USER };
        } finally {
            userPending.delete(uid);
        }
    })();

    userPending.set(uid, req);
    return req;
}

function updateAuthorElementsInDOM(uid, u) {
    if (!commentsList) return;
    const escapedUid = CSS.escape(uid);
    const profileHref = C.buildProfileHref(u.name || "user", uid, userCache);
    const badgesHtml = `${u.verified ? C.VERIFIED_SVG : ""}${C.getRoleIcon(u.role)}`;

    commentsList.querySelectorAll(`.comment-tst[data-uid="${escapedUid}"]`).forEach(wrap => {
        const authorLink = wrap.querySelector(".comment-author-link");
        if (authorLink) authorLink.href = profileHref;

        const authorImg = wrap.querySelector(".comment-author-img");
        if (authorImg) {
            authorImg.src = u.photo;
            authorImg.alt = u.name;
        }

        const authorName = wrap.querySelector(".comment-author-name");
        if (authorName) {
            authorName.href = profileHref;
            authorName.textContent = u.name;
        }

        const badges = wrap.querySelector(".comment-author-badges");
        if (badges) badges.innerHTML = badgesHtml;
    });

    commentsList.querySelectorAll(`.reply-card[data-uid="${escapedUid}"]`).forEach(card => {
        const authorLink = card.querySelector(".reply-author-link");
        if (authorLink) authorLink.href = profileHref;

        const authorImg = card.querySelector(".reply-author-img");
        if (authorImg) {
            authorImg.src = u.photo;
            authorImg.alt = u.name;
        }

        const authorName = card.querySelector(".reply-author-name");
        if (authorName) {
            authorName.href = profileHref;
            authorName.textContent = u.name;
        }

        const badges = card.querySelector(".reply-author-badges");
        if (badges) badges.innerHTML = badgesHtml;
    });
}

async function refreshStaleUsers() {
    const now = Date.now();
    const staleUids = new Set();

    for (const entry of entriesMap.values()) {
        if (entry.uid) {
            const cached = userCache.get(entry.uid);
            if (!cached || now - (cached.cachedAt || 0) > C.USER_REFRESH_TTL) {
                staleUids.add(entry.uid);
            }
        }
        for (const r of entry.replies || []) {
            if (r.uid) {
                const cached = userCache.get(r.uid);
                if (!cached || now - (cached.cachedAt || 0) > C.USER_REFRESH_TTL) {
                    staleUids.add(r.uid);
                }
            }
        }
    }

    if (staleUids.size === 0) return;

    let anyUpdated = false;
    await Promise.all([...staleUids].map(async uid => {
        const prev = userCache.get(uid);
        const next = await getUserData(uid, true);
        if (!prev || prev.name !== next.name || prev.photo !== next.photo || prev.role !== next.role || prev.verified !== next.verified) {
            updateAuthorElementsInDOM(uid, next);
            anyUpdated = true;
        } else {
            anyUpdated = true; // refresh cachedAt in cache
        }
    }));

    if (anyUpdated) scheduleSaveCache();
}

function repliesAreEqual(a = [], b = []) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i].id !== b[i].id ||
            a[i].uid !== b[i].uid ||
            a[i].text !== b[i].text ||
            a[i].timestampMs !== b[i].timestampMs) {
            return false;
        }
    }
    return true;
}

function renderRepliesIntoDOM(commentId, replies) {
    const repliesDiv = document.getElementById(`replies-${commentId}`);
    if (!repliesDiv) return;

    if (!replies.length) {
        repliesDiv.replaceChildren();
        return;
    }

    const fragment = document.createDocumentFragment();
    for (const reply of replies) {
        const userData = userCache.get(reply.uid) || C.DEFAULT_USER;
        fragment.appendChild(C.createReplyElement(commentId, reply, userData, {
            currentUser,
            currentUserData,
            usersMapOrObj: userCache
        }));
    }
    repliesDiv.replaceChildren(fragment);
}

async function syncReplies(commentId) {
    const entry = entriesMap.get(commentId);
    if (!entry) return;

    try {
        const snap = await getDocs(
            query(collection(db, "comments", commentId, "replies"), orderBy("timestamp", "asc"))
        );

        const nextReplies = snap.docs.map(docSnap => {
            const d = docSnap.data();
            return {
                id: docSnap.id,
                uid: d.uid,
                text: d.text,
                timestampMs: C.toMillis(d.timestamp)
            };
        });

        const currentEntry = entriesMap.get(commentId);
        if (!currentEntry) return;

        if (repliesAreEqual(currentEntry.replies, nextReplies)) {
            return;
        }

        await Promise.all([...new Set(nextReplies.map(r => r.uid).filter(Boolean))].map(uid => getUserData(uid)));
        if (!entriesMap.has(commentId)) return;

        currentEntry.replies = nextReplies;
        renderRepliesIntoDOM(commentId, nextReplies);
        scheduleSaveCache();
    } catch (error) {
        console.error("Error syncing replies:", error);
    }
}

function reorder() {
    const all = [...entriesMap.values()].sort(C.sortComments);
    const validSet = new Set(all.map(item => item.el));

    for (const child of [...commentsList.children]) {
        if (!validSet.has(child)) child.remove();
    }

    for (let i = 0; i < all.length; i++) {
        const expected = all[i].el;
        const currentAtI = commentsList.children[i];
        if (currentAtI !== expected) {
            commentsList.insertBefore(expected, currentAtI || null);
        }
    }

    if (commentsLabel) {
        commentsLabel.style.display = entriesMap.size > 0 ? "block" : "none";
    }
}

function updateCommentInPlace(entry, data, incomingTimestampMs) {
    const resolvedTimestampMs = incomingTimestampMs !== null ? incomingTimestampMs : entry.timestampMs;

    if (entry.text !== data.text) {
        entry.text = data.text;
        const textContainer = entry.el.querySelector(".comment-text-content");
        if (textContainer) textContainer.innerHTML = C.escapeHtml(data.text);
    }

    if (Boolean(entry.pinned) !== Boolean(data.pinned)) {
        entry.pinned = !!data.pinned;
        const bubble = entry.el.querySelector(".comment-bubble");
        if (bubble) {
            bubble.classList.toggle("pinned", !!data.pinned);
            const pinBadge = bubble.querySelector(".pin-badge");
            if (data.pinned && !pinBadge) {
                const author = bubble.querySelector(".bubble-author");
                if (author) author.insertAdjacentHTML("beforeend", `<div class="pin-badge">(مثبت)</div>`);
            } else if (!data.pinned && pinBadge) {
                pinBadge.remove();
            }
        }
    }

    if (resolvedTimestampMs !== entry.timestampMs || (entry.hasPendingTimestamp && incomingTimestampMs !== null)) {
        entry.timestampMs = resolvedTimestampMs;
        entry.hasPendingTimestamp = incomingTimestampMs === null;
        const timeEl = entry.el.querySelector(".comment-time");
        if (timeEl) timeEl.textContent = `٠ ${C.formatDate(resolvedTimestampMs)}`;
    }
}

function loadComments() {
    if (commentsUnsub) commentsUnsub();

    const q = query(collection(db, "comments"), orderBy("timestamp", "desc"));
    let initialServerSyncDone = false;

    commentsUnsub = onSnapshot(q, async (snapshot) => {
        const serverIds = new Set();
        const promises = [];
        const newlyAddedEntries = [];
        const isFirstUncachedRender = !hadCache && entriesMap.size === 0;
        let mutated = false;

        for (const docSnap of snapshot.docs) {
            const commentId = docSnap.id;
            serverIds.add(commentId);

            const data = docSnap.data();
            const incomingTimestampMs = C.toMillis(data.timestamp);
            const existing = entriesMap.get(commentId);

            if (!existing) {
                const promise = (async () => {
                    const userData = await getUserData(data.uid);
                    if (entriesMap.has(commentId)) return;

                    const commentObj = {
                        id: commentId,
                        uid: data.uid,
                        text: data.text,
                        pinned: !!data.pinned,
                        timestampMs: incomingTimestampMs ?? Date.now(),
                        hasPendingTimestamp: incomingTimestampMs === null,
                        replies: []
                    };

                    const wrap = C.createCommentElement(commentObj, userData, userCache, {
                        currentUser,
                        currentUserData
                    });

                    const entry = { el: wrap, ...commentObj };
                    entriesMap.set(commentId, entry);
                    newlyAddedEntries.push(entry);
                    mutated = true;

                    if (!snapshot.metadata.fromCache || !hadCache) {
                        syncedRepliesOnLoad.add(commentId);
                        syncReplies(commentId);
                    }
                })();
                promises.push(promise);
            } else {
                const timeResolved = existing.hasPendingTimestamp && incomingTimestampMs !== null;
                const changed =
                    existing.text !== data.text ||
                    Boolean(existing.pinned) !== Boolean(data.pinned) ||
                    (incomingTimestampMs !== null && incomingTimestampMs !== existing.timestampMs) ||
                    timeResolved;

                if (changed) {
                    updateCommentInPlace(existing, data, incomingTimestampMs);
                    mutated = true;
                }

                if (!snapshot.metadata.fromCache && !syncedRepliesOnLoad.has(commentId)) {
                    syncedRepliesOnLoad.add(commentId);
                    syncReplies(commentId);
                }
            }
        }

        await Promise.all(promises);

        if (!snapshot.metadata.fromCache) {
            for (const id of [...entriesMap.keys()]) {
                if (!serverIds.has(id)) {
                    const entry = entriesMap.get(id);
                    entry?.el?.remove();
                    entriesMap.delete(id);
                    mutated = true;
                }
            }
        }

        if (isFirstUncachedRender && entriesMap.size === 0) {
            commentsList.replaceChildren();
        }

        if (mutated) {
            reorder();
            if (newlyAddedEntries.length > 0) {
                newlyAddedEntries.sort(C.sortComments);
                C.animateIn(newlyAddedEntries.map(e => e.el), 0);
            }
            scheduleSaveCache();
        } else if (commentsLabel) {
            commentsLabel.style.display = entriesMap.size > 0 ? "block" : "none";
        }

        syncAuthControls();

        if (!snapshot.metadata.fromCache && !initialServerSyncDone) {
            initialServerSyncDone = true;
            refreshStaleUsers();
        }
    });
}

if (commentsList) {
    commentsList.addEventListener("click", async (e) => {
        const replyToggleBtn = e.target.closest(".reply-toggle-btn");
        if (replyToggleBtn) {
            const commentId = replyToggleBtn.dataset.id;
            if (!currentUser) {
                showAlert("سجل الدخول أولاً", true);
                return;
            }
            const form = document.getElementById(`reply-form-${commentId}`);
            if (form) {
                form.classList.toggle("open");
                if (form.classList.contains("open")) {
                    form.querySelector("textarea")?.focus();
                }
            }
            return;
        }

        const replySubmitBtn = e.target.closest(".reply-submit-btn");
        if (replySubmitBtn) {
            const commentId = replySubmitBtn.dataset.id;
            const form = document.getElementById(`reply-form-${commentId}`);
            const input = form?.querySelector(".reply-input");
            const text = input?.value?.trim();
            if (!text || !currentUser) return;

            replySubmitBtn.disabled = true;
            try {
                const docRef = await addDoc(collection(db, "comments", commentId, "replies"), {
                    uid: currentUser.uid,
                    text,
                    timestamp: serverTimestamp()
                });
                input.value = "";
                form?.classList.remove("open");

                const entry = entriesMap.get(commentId);
                if (entry) {
                    await getUserData(currentUser.uid);
                    entry.replies = [
                        ...(entry.replies || []),
                        {
                            id: docRef.id,
                            uid: currentUser.uid,
                            text,
                            timestampMs: Date.now()
                        }
                    ];
                    renderRepliesIntoDOM(commentId, entry.replies);
                    saveCacheNow();
                    syncReplies(commentId);
                }
                showAlert("تم إرسال الرد بنجاح");
            } catch (error) {
                showAlert("فشل إرسال الرد", true);
                console.error(error);
            } finally {
                replySubmitBtn.disabled = false;
            }
            return;
        }

        const deleteCommentBtn = e.target.closest(".meta-action.delete");
        if (deleteCommentBtn) {
            const commentId = deleteCommentBtn.dataset.id;
            if (!confirm("حذف هذا التعليق؟")) return;
            try {
                await deleteDoc(doc(db, "comments", commentId));
                showAlert("تم حذف التعليق.");
            } catch (error) {
                showAlert("فشل حذف التعليق", true);
                console.error(error);
            }
            return;
        }

        const deleteReplyBtn = e.target.closest(".delete-reply-btn");
        if (deleteReplyBtn) {
            const replyId = deleteReplyBtn.dataset.rid;
            const commentId = deleteReplyBtn.dataset.cid;
            const replyUid = deleteReplyBtn.dataset.uid;
            if (!confirm("حذف هذا الرد؟")) return;

            try {
                await deleteDoc(doc(db, "comments", commentId, "replies", replyId));
                await adjustCommentCount(replyUid, -1);
                const entry = entriesMap.get(commentId);
                if (entry) {
                    entry.replies = (entry.replies || []).filter(r => r.id !== replyId);
                    renderRepliesIntoDOM(commentId, entry.replies);
                    saveCacheNow();
                }
                showAlert("تم حذف الرد.");
            } catch (error) {
                showAlert("فشل حذف الرد", true);
                console.error(error);
            }
        }
    });
}

if (commentForm) {
    commentForm.addEventListener("submit", async e => {
        e.preventDefault();
        const text = commentInput?.value?.trim();
        if (!text || !currentUser) {
            showAlert("الرجاء تسجيل الدخول أولاً", true);
            return;
        }

        const submitBtn = commentForm.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;

        try {
            await addDoc(collection(db, "comments"), {
                uid: currentUser.uid,
                text,
                pinned: false,
                timestamp: serverTimestamp()
            });
            await adjustCommentCount(currentUser.uid, 1);
            if (commentInput) commentInput.value = "";
            showAlert("تم نشر التعليق بنجاح");
        } catch (error) {
            showAlert("فشل نشر التعليق.", true);
            console.error(error);
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    });
}

onAuthStateChanged(auth, async user => {
    currentUser = user;
    if (user) {
        if (currentUserAvatar) {
            currentUserAvatar.src = user.photoURL || C.DEFAULT_AVATAR;
        }
        const userRef = doc(db, "users", user.uid);
        try {
            const snap = await getDoc(userRef);
            if (snap.exists()) {
                const userData = snap.data();
                currentUserData = { role: userData.role || null };
                if (currentUserAvatar && userData.photo) {
                    currentUserAvatar.src = userData.photo;
                }
            } else {
                currentUserData = null;
            }
        } catch (error) {
            console.error("Error fetching user data:", error);
        }
    } else {
        currentUserData = null;
        if (currentUserAvatar) {
            currentUserAvatar.src = C.DEFAULT_AVATAR;
        }
    }

    authResolved = true;
    syncAuthControls();
});

loadComments();
