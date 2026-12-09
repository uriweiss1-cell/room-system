import { useState, useEffect } from 'react';
import api from '../../api';
import { DAYS, ROLES, ROLE_COLORS } from '../../constants';
import { useAuth } from '../../context/AuthContext';
export default function AdminAssignments({ readOnly = false }) {
  const { perms } = useAuth();
  const [assignments, setAssignments] = useState([]);
  const [users, setUsers] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [importing, setImporting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [applying, setApplying] = useState(null);
  const [genResult, setGenResult] = useState(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('lastGenResult'));
      if (!stored) return null;
      // Invalidate stale cache: if roomWishMismatches entries are missing assignmentId
      // (added in a recent deploy), force a fresh algorithm run.
      if (stored.roomWishMismatches?.length > 0 && stored.roomWishMismatches[0].assignmentId == null) {
        localStorage.removeItem('lastGenResult');
        return null;
      }
      return stored;
    } catch { return null; }
  });
  const [viewMode, setViewMode] = useState('grid'); // grid | day | employee
  const [selectedDay, setSelectedDay] = useState(0);
  const [search, setSearch] = useState('');
  const [alertSearch, setAlertSearch] = useState('');
  const alertFilter = name => !alertSearch.trim() || (name || '').toLowerCase().includes(alertSearch.trim().toLowerCase());
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({ user_id: '', room_id: '', day_of_week: 0, start_time: '08:00', end_time: '17:00' });
  const [msg, setMsg] = useState('');
  const [showGuest, setShowGuest] = useState(false);
  const [guestForm, setGuestForm] = useState({ guest_name: '', specific_date: (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; })(), start_time: '08:00', end_time: '17:00' });
  const [guestStep, setGuestStep] = useState('form'); // 'form' | 'pick-room'
  const [guestAvailableRooms, setGuestAvailableRooms] = useState([]);
  const [guestSearching, setGuestSearching] = useState(false);
  const [guests, setGuests] = useState([]);
  const [resolving, setResolving] = useState(null); // `${pcIdx}-notify` or `${pcIdx}-${blockerIdx}`
  const [notifyMsgs, setNotifyMsgs] = useState({}); // pcIdx -> string
  const [schedules, setSchedules] = useState([]);
  // Track room+day+time slots that were applied — used to filter out suggestions that would now conflict
  const [occupiedSlots, setOccupiedSlots] = useState([]);
  const [debugUserId, setDebugUserId] = useState('');
  const [debugResult, setDebugResult] = useState(null);
  const [debugLoading, setDebugLoading] = useState(false);
  const [editingSlot, setEditingSlot] = useState(null); // { id, user_name, room_name, room_id, day }
  const [editForm, setEditForm] = useState({ start_time: '', end_time: '', room_id: '' });
  const [weekOffset, setWeekOffset] = useState(0);
  const [weeklyOneTime, setWeeklyOneTime] = useState({ oneTime: [], absences: [] });
  const [absenceNoteId, setAbsenceNoteId] = useState(null);
  const [backups, setBackups] = useState([]);
  const [showBackups, setShowBackups] = useState(false);
  const [backupMsg, setBackupMsg] = useState('');
  const [auditResult, setAuditResult] = useState(null);
  const [auditing, setAuditing] = useState(false);
  const [showAudit, setShowAudit] = useState(false);
  const [draftMode, setDraftMode] = useState(false);
  const [draftExists, setDraftExists] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const [draftDiff, setDraftDiff] = useState(null);
  const [approving, setApproving] = useState(false);
  const [initingDraft, setInitingDraft] = useState(false);
  const [exportingReport, setExportingReport] = useState(false);
  // dismissedPanels: panelKey → count at time of dismissal
  // Panel re-appears only when current count exceeds dismissed count
  const [dismissedPanels, setDismissedPanels] = useState(() => {
    try { return JSON.parse(localStorage.getItem('dismissedPanels')) || {}; } catch { return {}; }
  });
  const dismissPanel = (key, count) => {
    setDismissedPanels(prev => {
      const updated = { ...prev, [key]: count };
      localStorage.setItem('dismissedPanels', JSON.stringify(updated));
      return updated;
    });
  };
  const undismissPanel = (key) => {
    setDismissedPanels(prev => {
      const updated = { ...prev };
      delete updated[key];
      localStorage.setItem('dismissedPanels', JSON.stringify(updated));
      return updated;
    });
  };
  const isPanelVisible = (key, count) => {
    if (!count) return false;
    const d = dismissedPanels[key];
    return d == null || count > d;
  };

  // Compute Sun–Fri dates for the selected week
  const weekDates = (() => {
    const today = new Date();
    const sunday = new Date(today);
    sunday.setDate(today.getDate() - today.getDay() + weekOffset * 7);
    return [0,1,2,3,4,5].map(d => {
      const dt = new Date(sunday); dt.setDate(sunday.getDate() + d);
      return `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}-${String(dt.getDate()).padStart(2,'0')}`;
    });
  })();

  const loadWeeklyOneTime = () => {
    api.get('/assignments/weekly-one-time', { params: { from: weekDates[0], to: weekDates[5] } })
      .then(r => setWeeklyOneTime(r.data)).catch(() => {});
  };

  useEffect(() => { load(); loadGuests(); checkDraftStatus(); }, []);
  useEffect(() => { loadWeeklyOneTime(); }, [weekOffset]);
  const loadGuests = () => api.get('/assignments/guests').then(r => setGuests(r.data)).catch(() => {});
  const load = async (overrideDraftMode) => {
    const useDraft = overrideDraftMode !== undefined ? overrideDraftMode : draftMode;
    const [a, u, r] = await Promise.all([
      api.get('/assignments/all', useDraft ? { params: { source: 'draft' } } : {}),
      api.get('/users'),
      api.get('/rooms'),
    ]);
    setAssignments(a.data);
    setUsers(u.data.filter(u => u.is_active));
    setRooms(r.data);
    // Schedules are secondary — load separately so a failure doesn't break the main page
    try { const s = await api.get('/schedules/all'); setSchedules(s.data); } catch {}
  };

  const checkDraftStatus = async () => {
    try { const r = await api.get('/assignments/draft-status'); setDraftExists(r.data.exists); }
    catch {}
  };

  const initDraft = async () => {
    if (!confirm('יצירת טיוטה תעתיק את השיבוץ הפעיל הנוכחי לטיוטה חדשה. להמשיך?')) return;
    setInitingDraft(true);
    try {
      await api.post('/assignments/init-draft');
      setDraftExists(true);
      setDraftMode(true);
      setDraftDiff(null);
      setShowDiff(false);
      setGenResult(null);
      localStorage.removeItem('lastGenResult');
      load(true);
      setMsg('טיוטה נוצרה מהשיבוץ הפעיל');
    } catch (e) { setMsg('שגיאה: ' + (e.response?.data?.error || e.message)); }
    finally { setInitingDraft(false); }
  };

  const deleteDraft = async () => {
    if (!confirm('למחוק את הטיוטה? כל השינויים שבוצעו בה יאבדו.')) return;
    try {
      await api.delete('/assignments/draft');
      setDraftMode(false);
      setDraftExists(false);
      setDraftDiff(null);
      setShowDiff(false);
      setGenResult(null);
      localStorage.removeItem('lastGenResult');
      load(false);
      setMsg('הטיוטה נמחקה');
    } catch (e) { setMsg('שגיאה: ' + (e.response?.data?.error || e.message)); }
  };

  const approveDraft = async () => {
    if (!confirm('אישור הטיוטה יחליף את השיבוץ הפעיל במלואו. פעולה זו אינה הפיכה. להמשיך?')) return;
    setApproving(true);
    try {
      await api.post('/assignments/approve-draft');
      setDraftMode(false);
      setDraftExists(false);
      setDraftDiff(null);
      setShowDiff(false);
      localStorage.removeItem('lastGenResult');
      setGenResult(null);
      load(false);
      setMsg('הטיוטה אושרה ופורסמה בהצלחה');
    } catch (e) { setMsg('שגיאה: ' + (e.response?.data?.error || e.message)); }
    finally { setApproving(false); }
  };

  const loadDiff = async () => {
    try { const r = await api.get('/assignments/draft-diff'); setDraftDiff(r.data); }
    catch (e) { setMsg('שגיאה בטעינת השוואה: ' + (e.response?.data?.error || e.message)); }
  };

  const importFromDoc = async () => {
    if (!confirm('פעולה זו תייבא את שיבוץ החדרים מקובץ תשפ"ו, תשנה שמות חדרים ותיצור עובדים חדשים. להמשיך?')) return;
    setImporting(true); setGenResult(null);
    try {
      const r = await api.post('/import');
      setGenResult({ message: r.data.message + ' — ' + r.data.details });
      load();
    } catch (e) { setGenResult({ message: 'שגיאה: ' + (e.response?.data?.error || e.message) }); }
    finally { setImporting(false); }
  };

  const generate = async () => {
    if (!confirm('הפעלת אלגוריתם שיבוץ:\n• שיבוצים קיימים נשמרים כנקודת מוצא\n• עובדים שביקשו לעבור חדר — יועברו אם אפשר\n• שעות חדשות בלוח הזמנים — יתווספו\n• ימים שהוסרו מלוח הזמנים — השיבוץ שלהם יימחק\n\nלהמשיך?')) return;
    setGenerating(true); setGenResult(null); setOccupiedSlots([]);
    try {
      const r = await api.post('/assignments/generate');
      setGenResult(r.data);
      localStorage.setItem('lastGenResult', JSON.stringify(r.data));
      load();
    } catch (e) { setGenResult({ message: 'שגיאה: ' + (e.response?.data?.error || e.message) }); }
    finally { setGenerating(false); }
  };

  const applySuggestion = async (action, tipKey, conflictUserName, slotDay, slotTime) => {
    setApplying(tipKey);
    try {
      const r = await api.post('/assignments/apply-suggestion', { action });

      // Determine which room+day+time slots are now occupied by the applied action
      const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
      const ovlp = (s1, e1, s2, e2) => toMin(s1) < toMin(e2) && toMin(e1) > toMin(s2);

      let newOccupied = [];
      if (action.type === 'split' || action.type === 'partial') {
        newOccupied = (action.parts || []).map(p => ({ roomId: p.roomId, day: action.day, start: p.start, end: p.end }));
      } else if (action.type === 'shift') {
        newOccupied = [{ roomId: action.roomId, day: action.day, start: action.start, end: action.end }];
      } else if (action.type === 'displace') {
        newOccupied = [{ roomId: action.fromRoomId, day: action.day, start: action.conflictStart, end: action.conflictEnd }];
      }

      // All occupied slots including previously applied ones (read from closure — correct snapshot)
      const allOccupied = [...occupiedSlots, ...newOccupied];

      // Returns true if a tip's proposed assignment would conflict with any occupied slot
      const tipUsesOccupied = tip => {
        if (!tip.action) return false;
        const a = tip.action;
        if (a.type === 'split' || a.type === 'partial') {
          return (a.parts || []).some(p =>
            allOccupied.some(o => o.roomId === p.roomId && o.day === a.day && ovlp(p.start, p.end, o.start, o.end)));
        }
        if (a.type === 'shift') {
          return allOccupied.some(o => o.roomId === a.roomId && o.day === a.day && ovlp(a.start, a.end, o.start, o.end));
        }
        if (a.type === 'displace') {
          return allOccupied.some(o => o.roomId === a.fromRoomId && o.day === a.day && ovlp(a.conflictStart, a.conflictEnd, o.start, o.end));
        }
        return false;
      };

      // Update suggestions: remove the resolved slot and filter tips that use now-occupied rooms
      setGenResult(prev => {
        if (!prev) return prev;
        const newSuggestions = (prev.suggestions ?? []).map(sg => {
          const isResolved = sg.userName === conflictUserName;
          return {
            ...sg,
            slots: sg.slots
              // Remove the specific slot that was just resolved
              .filter(slot => !(isResolved && slot.day === slotDay && slot.time === slotTime))
              // Remove tips that would now conflict with occupied rooms
              .map(slot => ({ ...slot, tips: slot.tips.filter(tip => !tipUsesOccupied(tip)) }))
              // Remove slots with no remaining actionable tips
              .filter(slot => slot.tips.length > 0),
          };
        }).filter(sg => sg.slots.length > 0); // Remove users with all conflicts resolved

        const updated = { ...prev, suggestions: newSuggestions, applyMsg: r.data.message, applyError: null };
        localStorage.setItem('lastGenResult', JSON.stringify(updated)); // keep localStorage in sync
        return updated;
      });

      setOccupiedSlots(allOccupied);
      load();
    } catch (e) {
      setGenResult(prev => ({ ...prev, applyError: 'שגיאה: ' + (e.response?.data?.error || e.message), applyMsg: null }));
    } finally { setApplying(null); }
  };

  const assignTogether = async (userId, roomId, day, start, end, userName, roomName) => {
    if (!confirm(`לשבץ את ${userName} יחד בחדר ${roomName} (יום ${DAYS[day]}, ${start}–${end})?`)) return;
    try {
      await api.post('/assignments', { user_id: userId, room_id: roomId, day_of_week: day, start_time: start, end_time: end, replace_overlap: true });
      setGenResult(prev => ({ ...prev, applyMsg: `${userName} שובץ יחד בחדר ${roomName}` }));
      load();
    } catch (e) {
      if (e.response?.status === 409 && e.response?.data?.conflict) {
        const { message } = e.response.data;
        if (confirm(`${message}\nלשבץ בכל זאת?`)) {
          try {
            await api.post('/assignments', { user_id: userId, room_id: roomId, day_of_week: day, start_time: start, end_time: end, replace_overlap: true, force: true });
            setGenResult(prev => ({ ...prev, applyMsg: `${userName} שובץ יחד בחדר ${roomName}` }));
            load();
          } catch (e2) { setGenResult(prev => ({ ...prev, applyError: 'שגיאה: ' + (e2.response?.data?.error || e2.message) })); }
        }
      } else {
        setGenResult(prev => ({ ...prev, applyError: 'שגיאה: ' + (e.response?.data?.error || e.message) }));
      }
    }
  };

  const resolvePreference = async (action, payload, key, dismissUserId) => {
    setResolving(key);
    try {
      const r = await api.post('/assignments/resolve-preference', { action, ...payload });
      setGenResult(prev => {
        if (!prev) return prev;
        // Remove the preference conflict card for this user after notify or displace
        const updatedPCs = dismissUserId
          ? (prev.preferenceConflicts || []).filter(pc => pc.userId !== dismissUserId)
          : prev.preferenceConflicts;
        const updated = { ...prev, preferenceConflicts: updatedPCs, applyMsg: r.data.message, applyError: null };
        localStorage.setItem('lastGenResult', JSON.stringify(updated));
        return updated;
      });
      if (action === 'displace') load();
    } catch (e) {
      setGenResult(prev => ({ ...prev, applyError: 'שגיאה: ' + (e.response?.data?.error || e.message), applyMsg: null }));
    } finally { setResolving(null); }
  };

  const runAudit = async () => {
    setAuditing(true);
    try {
      const r = await api.get('/assignments/audit');
      setAuditResult(r.data);
      setShowAudit(true);
    } catch (e) { setMsg('שגיאה בבדיקת ציות: ' + (e.response?.data?.error || e.message)); }
    finally { setAuditing(false); }
  };

  const clearAll = async () => {
    if (!confirm('למחוק את כל השיבוצים הקבועים?')) return;
    await api.delete('/assignments/clear/permanent'); load();
  };

  const exportRoomHoursReport = async () => {
    setExportingReport(true);
    try {
      const res = await api.get('/reports/room-hours-report', { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `room-hours-${new Date().toISOString().slice(0,10)}.docx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setMsg('שגיאה בייצוא: ' + (e.response?.data?.error || e.message)); }
    finally { setExportingReport(false); }
  };

  const clearAutoSchedules = async () => {
    if (!confirm('פעולה זו תמחק את כל לוחות הזמנים שנוצרו אוטומטית ביבוא (עובדים שלא הגדירו חדר מועדף).\nעובדים שהגדירו לוח זמנים ידנית לא יושפעו.\nלהמשיך?')) return;
    try {
      const r = await api.delete('/schedules/clear-auto-imported');
      setMsg(r.data.message);
      load();
    } catch (e) { setMsg('שגיאה: ' + (e.response?.data?.error || e.message)); }
  };

  const dismissConflictSlot = async (suggestion, slot) => {
    // Remove this schedule slot from the backend so the algorithm won't regenerate the conflict
    try {
      await api.delete('/assignments/dismiss-slot', {
        data: { user_id: suggestion.userId, day_of_week: slot.day_of_week, start_time: slot.start_time, end_time: slot.end_time },
      });
    } catch (e) { /* best-effort — still dismiss from UI */ }

    setGenResult(prev => {
      if (!prev) return prev;
      const newSuggestions = (prev.suggestions ?? []).map(sg => ({
        ...sg,
        slots: sg.slots.filter(s =>
          !(sg.userName === suggestion.userName && s.day === slot.day && s.time === slot.time)
        ),
      })).filter(sg => sg.slots.length > 0);
      const updated = { ...prev, suggestions: newSuggestions };
      localStorage.setItem('lastGenResult', JSON.stringify(updated));
      return updated;
    });
  };

  const deleteAssignment = async id => {
    await api.delete(`/assignments/${id}`, draftMode ? { params: { source: 'draft' } } : {});
    load();
  };

  const deleteOneTime = async (id, label, isGuest = false) => {
    if (!confirm(`למחוק את השיבוץ החד-פעמי: ${label}?`)) return;
    if (isGuest) {
      await api.delete(`/assignments/${id}`);
    } else {
      await api.delete(`/requests/${id}`);
    }
    loadWeeklyOneTime();
  };

  const saveEdit = async () => {
    try {
      await api.put(`/assignments/${editingSlot.id}`, { ...editForm, ...(draftMode ? { source: 'draft' } : {}) });
      setEditingSlot(null);
      load();
    } catch (e) { setMsg('שגיאה: ' + (e.response?.data?.error || e.message)); }
  };

  const addAssignment = async () => {
    const extra = draftMode ? { target: 'draft' } : {};
    try {
      // replace_overlap removes any existing overlapping assignment for the same user/day
      // preventing accidental double-booking when adding manually
      await api.post('/assignments', { ...addForm, replace_overlap: true, ...extra });
      setShowAdd(false); load(); setMsg('שיבוץ נוסף');
    } catch (e) {
      if (e.response?.status === 409 && e.response?.data?.conflict) {
        const { message } = e.response.data;
        if (confirm(`${message}\nלשבץ בכל זאת?`)) {
          try {
            await api.post('/assignments', { ...addForm, replace_overlap: true, force: true, ...extra });
            setShowAdd(false); load(); setMsg('שיבוץ נוסף');
          } catch (e2) { setMsg('שגיאה: ' + (e2.response?.data?.error || e2.message)); }
        }
      } else {
        setMsg('שגיאה: ' + (e.response?.data?.error || e.message));
      }
    }
  };

  const searchGuestRooms = async () => {
    if (!guestForm.guest_name.trim()) { setMsg('יש להזין שם אורח'); return; }
    setGuestSearching(true);
    try {
      const r = await api.get('/requests/available-rooms', {
        params: { date: guestForm.specific_date, start_time: guestForm.start_time, end_time: guestForm.end_time },
      });
      setGuestAvailableRooms(r.data.filter(room => room.available));
      setGuestStep('pick-room');
    } catch (e) { setMsg('שגיאה: ' + (e.response?.data?.error || e.message)); }
    finally { setGuestSearching(false); }
  };

  const addGuest = async (roomId) => {
    try {
      const r = await api.post('/assignments/guest', { ...guestForm, room_id: roomId });
      setMsg(r.data.message);
      setShowGuest(false);
      setGuestStep('form');
      setGuestForm(p => ({ ...p, guest_name: '' }));
      loadGuests();
    } catch (e) { setMsg('שגיאה: ' + (e.response?.data?.error || e.message)); }
  };

  // Group by day
  const byDay = DAYS.map((_, i) => assignments.filter(a => a.day_of_week === i));
  // Group by employee
  const byEmployee = users.reduce((acc, u) => {
    acc[u.id] = { user: u, slots: assignments.filter(a => a.user_id === u.id) };
    return acc;
  }, {});

  const ROLE_LABELS = { psychiatrist: 'פסיכיאטר/ית', supervisor: 'מדריך/מנהל', art_therapist: 'מטפל/ת באמנות', clinical_intern: 'מתמחה קליני', educational_intern: 'מתמחה חינוכי', admin: 'מנהל מערכת' };
  const VIOLATION_LABELS = { unassigned_days: 'ימים ללא חדר', missing_priority_day: 'יום עדיפות ללא חדר', no_fixed_room: 'חדר לא קבוע', missing_day: 'יום ללא חדר', unsuitable_room: '⚠️ חדר לא מתאים לטיפול באמנות' };

  return (
    <div className="space-y-5">
      {/* Audit modal */}
      {showAudit && auditResult && (
        <div className="fixed inset-0 bg-black/50 flex items-start justify-center z-50 p-4 overflow-y-auto" onClick={() => setShowAudit(false)}>
          <div className="bg-white rounded-2xl shadow-2xl p-6 w-full max-w-2xl my-6 space-y-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-lg">🔍 בדיקת ציות לקריטריוני השיבוץ</h3>
              <button className="text-gray-400 hover:text-gray-600 text-xl" onClick={() => setShowAudit(false)}>✕</button>
            </div>
            {/* Summary */}
            <div className="flex gap-4 text-sm">
              <div className="bg-green-50 border border-green-200 rounded-xl px-4 py-2 text-center">
                <div className="text-2xl font-bold text-green-700">{auditResult.okCount}</div>
                <div className="text-green-600">עמידה בקריטריונים</div>
              </div>
              <div className={`border rounded-xl px-4 py-2 text-center ${auditResult.violations.length ? 'bg-red-50 border-red-200' : 'bg-gray-50 border-gray-200'}`}>
                <div className={`text-2xl font-bold ${auditResult.violations.length ? 'text-red-700' : 'text-gray-500'}`}>{auditResult.violations.length}</div>
                <div className={auditResult.violations.length ? 'text-red-600' : 'text-gray-500'}>חריגות</div>
              </div>
              <div className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-2 text-center">
                <div className="text-2xl font-bold text-gray-600">{auditResult.totalChecked}</div>
                <div className="text-gray-500">עובדים עם לוח זמנים</div>
              </div>
            </div>

            {auditResult.violations.length === 0 ? (
              <div className="text-center py-6 text-green-700 font-medium">✅ כל השיבוצים עומדים בקריטריוני התפקיד</div>
            ) : (
              <div className="space-y-3 max-h-[60vh] overflow-y-auto">
                {auditResult.violations.map((v, i) => (
                  <div key={i} className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{v.userName}</span>
                      <span className="text-xs bg-red-100 border border-red-300 text-red-700 px-2 py-0.5 rounded">{ROLE_LABELS[v.role] || v.role}</span>
                      <span className="text-xs text-gray-500">ימי עבודה: {v.scheduledDays.join(', ')}</span>
                    </div>
                    {/* Room per day */}
                    <div className="text-xs flex flex-wrap gap-2">
                      {Object.entries(v.roomPerDay).map(([day, room]) => (
                        <span key={day} className="bg-white border border-gray-200 rounded px-2 py-0.5">
                          <span className="text-gray-500">{day}: </span>
                          <span className={room === '—' ? 'text-red-600 font-medium' : 'font-medium'}>{room}</span>
                        </span>
                      ))}
                    </div>
                    {/* Violations */}
                    <div className="space-y-1">
                      {v.violations.map((viol, j) => (
                        <div key={j} className="text-xs bg-white border border-red-200 rounded px-2 py-1 text-red-700">
                          <span className="font-medium">{VIOLATION_LABELS[viol.type] || viol.type}: </span>
                          {viol.message}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="text-xs text-gray-400 border-t border-gray-100 pt-2">
              הבדיקה בוחנת: חדר קבוע למטפלות באמנות (2 ימי עדיפות) · חדר מתאים לטיפול באמנות · חדר קבוע ל-2+ ימים למתמחים קליניים · שיבוץ בכל הימים לפסיכיאטרית ומדריך · מקסימום יום אחד ללא חדר לכולם
            </div>
          </div>
        </div>
      )}
      {/* Edit slot modal */}
      {editingSlot && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={() => setEditingSlot(null)}>
          <div className="bg-white rounded-2xl shadow-xl p-6 w-80 space-y-4" onClick={e => e.stopPropagation()}>
            <h3 className="font-bold text-lg">עריכת שיבוץ</h3>
            <div className="text-sm text-gray-600">
              <div><span className="font-medium">{editingSlot.user_name}</span></div>
              <div>יום {DAYS[editingSlot.day]}</div>
            </div>
            <div>
              <label className="label">חדר</label>
              <select className="select w-full" value={editForm.room_id}
                onChange={e => setEditForm(p => ({ ...p, room_id: e.target.value }))}>
                {rooms.map(r => <option key={r.id} value={r.id}>{r.name}{r.has_camera ? ' 🎥' : ''}</option>)}
              </select>
            </div>
            <div className="flex gap-3">
              <div className="flex-1">
                <label className="label">משעה</label>
                <input type="time" className="input w-full" value={editForm.start_time}
                  onChange={e => setEditForm(p => ({ ...p, start_time: e.target.value }))} />
              </div>
              <div className="flex-1">
                <label className="label">עד שעה</label>
                <input type="time" className="input w-full" value={editForm.end_time}
                  onChange={e => setEditForm(p => ({ ...p, end_time: e.target.value }))} />
              </div>
            </div>
            <div className="flex gap-2 justify-end">
              <button className="btn btn-ghost" onClick={() => setEditingSlot(null)}>ביטול</button>
              <button className="btn btn-primary" onClick={saveEdit}>שמור</button>
            </div>
          </div>
        </div>
      )}
      {/* Draft status bar */}
      {!readOnly && (
        <div className={`card border-2 ${draftMode ? 'border-amber-400 bg-amber-50' : 'border-gray-200'}`}>
          <div className="flex flex-wrap items-center gap-3">
            <div className={`px-3 py-1 rounded-full text-sm font-semibold ${draftMode ? 'bg-amber-300 text-amber-900' : 'bg-green-100 text-green-800'}`}>
              {draftMode ? '✏️ מצב טיוטה' : '✅ מצב פעיל'}
            </div>
            {!draftExists && !draftMode && (
              <button className="btn btn-ghost text-sm" onClick={initDraft} disabled={initingDraft}>
                {initingDraft ? 'יוצר...' : '📋 צור טיוטה'}
              </button>
            )}
            {draftExists && !draftMode && (
              <button className="btn btn-ghost text-sm text-amber-700 border-amber-300 hover:bg-amber-50"
                onClick={() => { setDraftMode(true); load(true); }}>
                ✏️ עבור לטיוטה
              </button>
            )}
            {draftMode && (
              <button className="btn btn-ghost text-sm"
                onClick={async () => { await loadDiff(); setShowDiff(p => !p); }}>
                📊 {showDiff ? 'הסתר השוואה' : 'הצג השוואה'}
              </button>
            )}
            {draftMode && (
              <>
                <button className="btn btn-ghost text-sm"
                  onClick={() => { setDraftMode(false); load(false); }}>
                  ← חזור לפעיל
                </button>
                {perms?.algorithm && (
                  <button className="btn btn-primary text-sm" onClick={approveDraft} disabled={approving}>
                    {approving ? 'מאשר...' : '✅ אשר ופרסם'}
                  </button>
                )}
                <button className="btn btn-ghost text-sm text-red-700 border-red-300 hover:bg-red-50"
                  onClick={deleteDraft} title="מחיקת הטיוטה — חזרה למצב פעיל ללא שמירת שינויים">
                  🗑 מחק טיוטה
                </button>
              </>
            )}
            <span className="text-xs text-gray-400 mr-auto">
              {draftMode ? 'שינויים בטיוטה לא גלויים לעובדים' : draftExists ? 'קיימת טיוטה ממתינה לאישור' : ''}
            </span>
          </div>
        </div>
      )}

      {/* Diff section */}
      {showDiff && draftDiff && (
        <div className="card border border-blue-200 bg-blue-50">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-bold text-lg">📊 השוואה: טיוטה מול פעיל</h3>
            <button className="btn btn-ghost text-sm" onClick={() => setShowDiff(false)}>סגור</button>
          </div>
          <div className="text-sm text-gray-600 mb-3">
            פעיל: <strong>{draftDiff.activeCount}</strong> שיבוצים | טיוטה: <strong>{draftDiff.draftCount}</strong> שיבוצים | שינויים: <strong>{draftDiff.changes.length}</strong>
          </div>
          {draftDiff.changes.length === 0 ? (
            <div className="text-gray-400 text-sm py-4 text-center">אין שינויים — הטיוטה זהה לשיבוץ הפעיל</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="tbl">
                <thead><tr><th>שינוי</th><th>עובד</th><th>יום</th><th>פרטים</th></tr></thead>
                <tbody>
                  {draftDiff.changes.map((c, i) => (
                    <tr key={i} className={c.type === 'added' ? 'bg-green-50' : c.type === 'removed' ? 'bg-red-50' : 'bg-yellow-50'}>
                      <td>
                        <span className={`px-2 py-0.5 rounded text-xs font-semibold ${c.type === 'added' ? 'bg-green-200 text-green-800' : c.type === 'removed' ? 'bg-red-200 text-red-800' : 'bg-yellow-200 text-yellow-800'}`}>
                          {c.type === 'added' ? '+ נוסף' : c.type === 'removed' ? '− הוסר' : '✎ שונה'}
                        </span>
                      </td>
                      <td className="font-medium">{c.user_name}</td>
                      <td>{c.day_name}</td>
                      <td className="text-sm text-gray-700">
                        {c.type === 'added' && `${c.room_name} ${c.start_time}–${c.end_time}`}
                        {c.type === 'removed' && `${c.room_name} ${c.start_time}–${c.end_time}`}
                        {c.type === 'modified' && `${c.from_room} ${c.from_start}–${c.from_end} ← ${c.to_room} ${c.to_start}–${c.to_end}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Controls */}
      <div className="card">
        <div className="flex flex-wrap items-center gap-3 justify-between mb-3">
          <h2 className="text-xl font-bold">{readOnly ? 'גריד שיבוץ חדרים' : 'שיבוץ חדרים'}{draftMode ? ' (טיוטה)' : ''}</h2>
          {!readOnly && (
            <div className="flex flex-wrap gap-2">
              {perms?.algorithm && draftMode && (
                <button className="btn btn-primary" onClick={generate} disabled={generating}>
                  {generating ? 'מחשב שיבוץ...' : '⚡ הפעל אלגוריתם שיבוץ'}
                </button>
              )}
              {draftMode && (
                <button className="btn btn-ghost" onClick={runAudit} disabled={auditing} title="בדוק שהשיבוצים בטיוטה עומדים בקריטריונים של כל תפקיד">
                  {auditing ? 'בודק...' : '🔍 בדיקת ציות'}
                </button>
              )}
              <button className="btn btn-ghost" onClick={() => { setShowAdd(true); setAddForm(p => ({ ...p, user_id: '' })); setMsg(''); setShowGuest(false); }}>+ הוסף שיבוץ ידני</button>
              <button className="btn btn-ghost text-teal-700 border-teal-300 hover:bg-teal-50" onClick={() => { setShowGuest(p => !p); setGuestStep('form'); setShowAdd(false); setMsg(''); }}>👤 שיבוץ אורח חד-פעמי</button>
              {perms?.algorithm && <>
                <button className="btn btn-ghost text-orange-700 border-orange-300 hover:bg-orange-50" onClick={clearAutoSchedules} title="מחק לוחות זמנים שנוצרו אוטומטית ביבוא">🧹 נקה לוחות אוטומטיים</button>
                <button className="btn btn-danger" onClick={clearAll}>מחק הכל</button>
              </>}
              <button className="btn btn-ghost text-purple-700 border-purple-300 hover:bg-purple-50" onClick={exportRoomHoursReport} disabled={exportingReport} title="השווה שעות חדר מתוכנן (מערכת פסיכולוגים) מול שיבוץ בפועל">
                {exportingReport ? 'מייצא...' : '📊 דוח שעות חדר'}
              </button>
            </div>
          )}
        </div>

        {!readOnly && msg && <div className={`px-4 py-2 rounded-lg text-sm mb-3 ${msg.startsWith('שגיאה') ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}`}>{msg}</div>}

        {!readOnly && showAdd && (
          <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 mb-4">
            <h3 className="font-semibold mb-3">הוספת שיבוץ ידני</h3>
            <div className="flex flex-wrap gap-3 items-end">
              <div><label className="label">עובד</label>
                <select className="select w-44" value={addForm.user_id} onChange={e => setAddForm(p=>({...p,user_id:e.target.value}))}>
                  <option value="">בחר...</option>
                  {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
              <div><label className="label">חדר</label>
                <select className="select w-32" value={addForm.room_id} onChange={e => setAddForm(p=>({...p,room_id:e.target.value}))}>
                  <option value="">בחר...</option>
                  {rooms.map(r => <option key={r.id} value={r.id}>{r.name}{r.has_camera ? ' 🎥' : ''}</option>)}
                </select>
              </div>
              <div><label className="label">יום</label>
                <select className="select w-24" value={addForm.day_of_week} onChange={e => setAddForm(p=>({...p,day_of_week:+e.target.value}))}>
                  {DAYS.map((d,i) => <option key={i} value={i}>{d}</option>)}
                </select>
              </div>
              <div><label className="label">משעה</label><input type="time" className="input w-28" value={addForm.start_time} onChange={e => setAddForm(p=>({...p,start_time:e.target.value}))} /></div>
              <div><label className="label">עד שעה</label><input type="time" className="input w-28" value={addForm.end_time} onChange={e => setAddForm(p=>({...p,end_time:e.target.value}))} /></div>
              <button className="btn btn-primary" onClick={addAssignment}>הוסף</button>
              <button className="btn btn-ghost" onClick={() => setShowAdd(false)}>ביטול</button>
            </div>
          </div>
        )}

        {!readOnly && showGuest && (
          <div className="bg-teal-50 border border-teal-200 rounded-xl p-4 mb-4">
            <h3 className="font-semibold mb-3 text-teal-900">שיבוץ אורח חד-פעמי</h3>

            {guestStep === 'form' && (
              <div className="flex flex-wrap gap-3 items-end">
                <div>
                  <label className="label">שם האורח *</label>
                  <input className="input w-44" placeholder="שם מלא..." value={guestForm.guest_name}
                    onChange={e => setGuestForm(p => ({ ...p, guest_name: e.target.value }))} />
                </div>
                <div>
                  <label className="label">תאריך *</label>
                  <input type="date" className="input w-36" value={guestForm.specific_date}
                    onChange={e => setGuestForm(p => ({ ...p, specific_date: e.target.value }))} />
                </div>
                <div>
                  <label className="label">משעה</label>
                  <input type="time" className="input w-28" value={guestForm.start_time}
                    onChange={e => setGuestForm(p => ({ ...p, start_time: e.target.value }))} />
                </div>
                <div>
                  <label className="label">עד שעה</label>
                  <input type="time" className="input w-28" value={guestForm.end_time}
                    onChange={e => setGuestForm(p => ({ ...p, end_time: e.target.value }))} />
                </div>
                <button className="btn btn-primary" onClick={searchGuestRooms} disabled={guestSearching}>
                  {guestSearching ? 'מחפש...' : 'חפש חדרים פנויים'}
                </button>
                <button className="btn btn-ghost" onClick={() => { setShowGuest(false); setGuestStep('form'); }}>ביטול</button>
              </div>
            )}

            {guestStep === 'pick-room' && (
              <div>
                <p className="text-sm text-teal-800 mb-3 font-medium">
                  בחר חדר לאורח <strong>{guestForm.guest_name}</strong> — {guestForm.specific_date} בין {guestForm.start_time}–{guestForm.end_time}
                </p>
                {guestAvailableRooms.length === 0 ? (
                  <p className="text-red-600 text-sm mb-3">אין חדרים פנויים בשעות אלו.</p>
                ) : (
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 mb-3">
                    {guestAvailableRooms.map(r => (
                      <button key={r.id}
                        className="border-2 border-teal-300 rounded-xl p-3 text-center hover:border-teal-600 hover:bg-teal-100 transition-colors"
                        onClick={() => addGuest(r.id)}>
                        <div className="text-base font-bold text-teal-800">{r.name}</div>
                        {r.notes && <div className="text-xs text-gray-500 mt-0.5">{r.notes}</div>}
                      </button>
                    ))}
                  </div>
                )}
                <button className="btn btn-ghost text-sm" onClick={() => setGuestStep('form')}>← חזור</button>
              </div>
            )}

            {guests.length > 0 && (
              <div className="mt-4">
                <p className="text-sm font-semibold text-teal-800 mb-2">אורחים קרובים:</p>
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-teal-100 text-right">
                      <th className="border border-teal-200 px-2 py-1">שם</th>
                      <th className="border border-teal-200 px-2 py-1">חדר</th>
                      <th className="border border-teal-200 px-2 py-1">תאריך</th>
                      <th className="border border-teal-200 px-2 py-1">שעות</th>
                      <th className="border border-teal-200 px-2 py-1"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {guests.map(g => (
                      <tr key={g.id} className="hover:bg-teal-50">
                        <td className="border border-teal-200 px-2 py-1 font-medium">{g.user_name}</td>
                        <td className="border border-teal-200 px-2 py-1">{g.room_name}</td>
                        <td className="border border-teal-200 px-2 py-1">{g.specific_date}</td>
                        <td className="border border-teal-200 px-2 py-1">{g.start_time}–{g.end_time}</td>
                        <td className="border border-teal-200 px-2 py-1">
                          <button className="text-red-500 hover:text-red-700"
                            onClick={async () => { await deleteAssignment(g.id); loadGuests(); }}>מחק</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {!readOnly && genResult && perms?.algorithm && draftMode && (
          <div className={`rounded-xl p-4 mb-4 ${genResult.conflicts?.length ? 'bg-yellow-50 border border-yellow-200' : 'bg-green-50 border border-green-200'}`}>
            <div className="flex items-center gap-3 flex-wrap">
              <p className="font-semibold flex-1">{genResult.message}</p>
              <input
                type="text"
                placeholder="חפש עובד בהתרעות..."
                value={alertSearch}
                onChange={e => setAlertSearch(e.target.value)}
                className="input input-sm w-44 text-sm border border-gray-300 rounded px-2 py-1"
              />
            </div>
            {genResult.applyMsg && <p className="text-green-700 text-sm mt-1 font-medium">✅ {genResult.applyMsg}</p>}
            {genResult.applyError && <p className="text-red-700 text-sm mt-1 font-medium">{genResult.applyError}</p>}

            {/* Completely unassigned — highest priority, shown first */}
            {isPanelVisible('completelyUnassigned', genResult.completelyUnassigned?.length) && (genResult.completelyUnassigned?.length || 0) > 0 && (
              <div className="mt-4 border-2 border-red-500 rounded-xl p-4 bg-red-50">
                <div className="flex items-center gap-2 mb-3">
                  <p className="font-bold text-red-900 text-base">🚨 עובדים שלא שובצו כלל ({genResult.completelyUnassigned.length}) — טעון טיפול</p>
                  <button className="mr-auto text-gray-400 hover:text-gray-700 text-xl leading-none" title="סגור" onClick={() => dismissPanel('completelyUnassigned', genResult.completelyUnassigned.length)}>×</button>
                </div>
                <div className="space-y-3">
                  {genResult.completelyUnassigned.filter(u => alertFilter(u.userName)).map((u, i) => (
                    <div key={i} className="bg-white border border-red-300 rounded-lg p-3 space-y-2">
                      <p className="font-bold text-red-800 text-sm">{u.userName}</p>
                      <div className="space-y-2">
                        {u.daysInfo.map((d, j) => (
                          <div key={j} className="text-xs border border-red-100 rounded p-2 bg-red-50">
                            <div className="flex flex-wrap gap-1 items-baseline mb-1">
                              <span className="font-semibold text-red-700">יום {d.dayName}:</span>
                              <span className="text-gray-600">שעות מבוקשות — {d.requestedSlots.map(s => `${s.start}–${s.end}`).join(', ')}</span>
                            </div>
                            {d.availableRooms?.length > 0 && (
                              <div className="mb-2">
                                <p className="text-green-700 font-medium mb-1">חדרים פנויים — בחר לשיבוץ ישיר:</p>
                                <div className="flex flex-wrap gap-1">
                                  {d.availableRooms.map((room, k) => (
                                    <button key={k}
                                      className="btn text-xs bg-green-100 border border-green-400 text-green-800 hover:bg-green-200 px-2 py-1 rounded"
                                      onClick={async () => {
                                        if (!confirm(`לשבץ את ${u.userName} לחדר ${room.name} ביום ${d.dayName}?`)) return;
                                        try {
                                          for (const slot of d.requestedSlots) {
                                            await api.post('/assignments', { user_id: u.userId, room_id: room.id, day_of_week: d.day, start_time: slot.start, end_time: slot.end, replace_overlap: true, ...(draftMode ? { target: 'draft' } : {}) });
                                          }
                                          setGenResult(prev => ({
                                            ...prev,
                                            applyMsg: `${u.userName} שובץ לחדר ${room.name} ביום ${d.dayName}`,
                                            completelyUnassigned: (prev.completelyUnassigned || []).map(emp =>
                                              emp.userId !== u.userId ? emp : { ...emp, daysInfo: emp.daysInfo.filter(di => di.day !== d.day) }
                                            ).filter(emp => emp.daysInfo.length > 0),
                                          }));
                                          load();
                                        } catch (e) {
                                          setGenResult(prev => ({ ...prev, applyError: 'שגיאה: ' + (e.response?.data?.error || e.message) }));
                                        }
                                      }}>
                                      {room.name}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                            {d.fullyCoveredEmployees.length > 0 ? (
                              <div>
                                <p className="text-gray-500 mb-1">{d.availableRooms?.length > 0 ? 'עובדים עם חדר מלא (מועמדים לפיצול / העברה):' : 'אין חדר פנוי — עובדים עם חדר מלא ביום זה (מועמדים לפיצול / העברה):'}</p>
                                <div className="space-y-0.5">
                                  {d.fullyCoveredEmployees.map((e, k) => (
                                    <div key={k} className="bg-white border border-gray-200 rounded px-2 py-1 flex flex-wrap gap-2">
                                      <span className="font-medium">{e.name}</span>
                                      <span className="text-gray-500">— {e.rooms.join(', ')}</span>
                                      <span className="text-gray-400">({e.times})</span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ) : !d.availableRooms?.length && (
                              <p className="text-orange-700">אין חדר פנוי וכל החדרים מחולקים — יש לבצע פיצול ידני</p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {!isPanelVisible('completelyUnassigned', genResult.completelyUnassigned?.length) && (genResult.completelyUnassigned?.length || 0) > 0 && (
              <button className="mt-2 text-xs text-red-700 font-semibold hover:underline" onClick={() => undismissPanel('completelyUnassigned')}>↩ הצג עובדים שלא שובצו כלל ({genResult.completelyUnassigned.length})</button>
            )}

            {isPanelVisible('suggestions', genResult.suggestions?.length) && (
              <div className="mt-4 space-y-4">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-yellow-800">הצעות לפתרון התנגשויות:</p>
                  <button className="mr-auto text-gray-400 hover:text-gray-700 text-xl leading-none" title="סגור" onClick={() => dismissPanel('suggestions', genResult.suggestions.length)}>×</button>
                </div>
                {genResult.suggestions.filter(s => alertFilter(s.userName)).map((s, i) => (
                  <div key={i} className="bg-white border border-yellow-200 rounded-xl p-3">
                    <p className="font-semibold text-gray-800 mb-2">{s.userName}</p>
                    {(() => {
                      const conflict = genResult.conflicts?.find(c => c.userName === s.userName);
                      const stats = conflict && genResult.userStats?.[conflict.userId];
                      if (!stats) return null;
                      return (
                        <div className="text-xs text-gray-500 bg-gray-50 rounded px-2 py-1 mb-2 flex flex-wrap gap-3">
                          <span>שובץ: {stats.assignedSlots}/{stats.totalSlots} ימים</span>
                          {stats.unassignedDays?.length > 0 && <span className="text-red-600">ללא חדר: {stats.unassignedDays.join(', ')}</span>}
                          {stats.assignedRooms?.length > 0 && <span>חדרים: {stats.assignedRooms.join(', ')}</span>}
                        </div>
                      );
                    })()}
                    {s.slots.map((slot, j) => (
                      <div key={j} className="mb-3">
                        <p className="text-xs font-medium text-yellow-700 mb-1">יום {slot.day} | {slot.time}</p>
                        {slot.tips.length === 0 ? (
                          <div className="flex items-center gap-2">
                            <p className="text-xs text-red-500">לא נמצאו חדרים פנויים — יש לשנות את לוח הזמנים</p>
                            <button className="text-xs text-gray-400 hover:text-gray-600 underline shrink-0"
                              onClick={() => dismissConflictSlot(s, slot)}>סגור</button>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            {slot.tips.map((tip, k) => (
                              <div key={k} className={`rounded-lg px-3 py-2 text-xs ${
                                tip.type === 'split' ? 'bg-green-50 border border-green-200' :
                                tip.type === 'partial' ? 'bg-blue-50 border border-blue-200' :
                                tip.type === 'shift' ? 'bg-purple-50 border border-purple-200' :
                                tip.type === 'displace' ? 'bg-orange-50 border border-orange-200' :
                                'bg-gray-50 border border-gray-200'
                              }`}>
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <p className="font-medium mb-1">{
                                      tip.type === 'split' ? '✅' :
                                      tip.type === 'partial' ? '🔵' :
                                      tip.type === 'shift' ? '🕐' :
                                      tip.type === 'displace' ? '🔄' : '📅'
                                    } {tip.label}</p>
                                    <ul className="space-y-0.5 pr-3">
                                      {tip.items.map((item, l) => <li key={l} className="text-gray-600">• {item}</li>)}
                                    </ul>
                                  </div>
                                  {tip.action && (
                                    <button
                                      className="shrink-0 bg-white border border-gray-300 hover:bg-green-50 hover:border-green-400 rounded-lg px-2 py-1 text-xs font-medium transition-colors"
                                      disabled={applying === `${i}-${j}-${k}`}
                                      onClick={() => applySuggestion(tip.action, `${i}-${j}-${k}`, s.userName, slot.day, slot.time)}>
                                      {applying === `${i}-${j}-${k}` ? '...' : 'אשר ↵'}
                                    </button>
                                  )}
                                </div>
                              </div>
                            ))}
                            {/* If all tips are info-only with no action, show dismiss */}
                            {slot.tips.every(t => !t.action) && (
                              <button className="text-xs text-gray-400 hover:text-gray-600 underline mt-1"
                                onClick={() => dismissConflictSlot(s, slot)}>
                                הבנתי — סגור
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
            {!isPanelVisible('suggestions', genResult.suggestions?.length) && (genResult.suggestions?.length || 0) > 0 && (
              <button className="mt-2 text-xs text-blue-600 hover:underline" onClick={() => undismissPanel('suggestions')}>↩ הצג הצעות לפתרון ({genResult.suggestions.length})</button>
            )}
            {isPanelVisible('contested', genResult.preferenceConflicts?.filter(pc => pc.type === 'contested').length) && (
              <div className="mt-4 space-y-3">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-red-700">🔴 חדרים שנדרשו על ידי יותר מעובד אחד — יש להכריע ידנית:</p>
                  <button className="mr-auto text-gray-400 hover:text-gray-700 text-xl leading-none" title="סגור" onClick={() => dismissPanel('contested', genResult.preferenceConflicts.filter(pc => pc.type === 'contested').length)}>×</button>
                </div>
                {genResult.preferenceConflicts.filter(pc => pc.type === 'contested' && alertFilter(pc.userName)).map((pc, i) => {
                  const [resolving2, setResolving2] = [null, () => {}]; // local stub — handled via assignConflict below
                  return (
                    <div key={i} className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm space-y-2">
                      <p className="font-semibold text-red-800">חדר {pc.roomName} — נדרש על ידי {pc.claimants.length} עובדים</p>
                      <p className="text-xs text-red-600">האלגוריתם לא שיבץ אף אחד לחדר זה — הכרע מי יקבל אותו:</p>
                      <div className="space-y-2">
                        {pc.claimants.map((c, j) => (
                          <div key={j} className="bg-white border border-red-100 rounded-lg px-3 py-2 flex flex-wrap items-center gap-2">
                            <div className="flex-1 text-xs">
                              <span className="font-semibold">{c.userName}</span>
                              {c.assignedRoomName
                                ? <span className="text-gray-500"> — שובץ כעת ל{c.assignedRoomName}</span>
                                : <span className="text-red-500"> — לא שובץ</span>}
                              <span className="text-gray-400 mr-1">
                                ({c.slots.map(s => `${DAYS[s.day_of_week]} ${s.start_time}–${s.end_time}`).join(', ')})
                              </span>
                            </div>
                            <button
                              className="btn text-xs bg-blue-50 border border-blue-300 text-blue-800 hover:bg-blue-100"
                              onClick={async () => {
                                if (!confirm(`לשבץ את ${c.userName} לחדר ${pc.roomName}?`)) return;
                                try {
                                  const r = await api.post('/assignments/assign-contested', {
                                    assignments: [{ userId: c.userId, slots: c.slots }],
                                    roomId: pc.roomId,
                                  });
                                  setGenResult(prev => ({ ...prev, applyMsg: r.data.message, applyError: null }));
                                  load();
                                } catch (e) {
                                  setGenResult(prev => ({ ...prev, applyError: 'שגיאה: ' + (e.response?.data?.error || e.message) }));
                                }
                              }}>
                              שבץ {c.userName} לחדר {pc.roomName}
                            </button>
                          </div>
                        ))}
                      </div>
                      <button
                        className="btn text-xs bg-purple-50 border border-purple-300 text-purple-800 hover:bg-purple-100 w-full"
                        onClick={async () => {
                          if (!confirm(`לשבץ את כולם יחד בחדר ${pc.roomName}?`)) return;
                          try {
                            const r = await api.post('/assignments/assign-contested', {
                              assignments: pc.claimants.map(c => ({ userId: c.userId, slots: c.slots })),
                              roomId: pc.roomId,
                            });
                            setGenResult(prev => ({ ...prev, applyMsg: r.data.message, applyError: null }));
                            load();
                          } catch (e) {
                            setGenResult(prev => ({ ...prev, applyError: 'שגיאה: ' + (e.response?.data?.error || e.message) }));
                          }
                        }}>
                        שבץ את כולם יחד בחדר {pc.roomName}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            {!isPanelVisible('contested', genResult.preferenceConflicts?.filter(pc => pc.type === 'contested').length) && (genResult.preferenceConflicts?.filter(pc => pc.type === 'contested').length || 0) > 0 && (
              <button className="mt-2 text-xs text-blue-600 hover:underline" onClick={() => undismissPanel('contested')}>↩ הצג חדרים שנדרשו ביותר מעובד ({genResult.preferenceConflicts.filter(pc => pc.type === 'contested').length})</button>
            )}
            {isPanelVisible('preference', genResult.preferenceConflicts?.filter(pc => !pc.type).length) && (
              <div className="mt-4 space-y-3">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-orange-700">⚠️ חדר מועדף תפוס — עובדים שרצו חדר ספציפי אך שובצו לאחר:</p>
                  <button className="mr-auto text-gray-400 hover:text-gray-700 text-xl leading-none" title="סגור" onClick={() => dismissPanel('preference', genResult.preferenceConflicts.filter(pc => !pc.type).length)}>×</button>
                </div>
                {genResult.preferenceConflicts.filter(pc => !pc.type && alertFilter(pc.userName)).map((pc, i) => {
                  const stats = genResult.userStats?.[pc.userId];
                  const blockers = pc.blockers || (pc.takenByUserId ? [{ userId: pc.takenByUserId, userName: pc.takenByUserName }] : []);
                  const room = rooms.find(r => r.name === pc.wantedRoomName);
                  const notifyKey = `${i}-notify`;
                  return (
                    <div key={i} className="bg-orange-50 border border-orange-200 rounded-xl p-3 text-sm space-y-2">
                      {/* Header */}
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{pc.userName}</span>
                        <span className="text-orange-700 text-xs">ביקש חדר {pc.wantedRoomName}</span>
                        {(pc.assignedRoomName || stats?.assignedRooms?.length > 0)
                          ? <span className="inline-flex items-center gap-1 bg-green-100 border border-green-300 text-green-800 font-semibold px-2 py-0.5 rounded text-xs">✓ שובץ בפועל: {pc.assignedRoomName || stats.assignedRooms.join(', ')}</span>
                          : <span className="inline-flex items-center bg-red-100 border border-red-300 text-red-700 font-semibold px-2 py-0.5 rounded text-xs">✗ לא שובץ כלל</span>}
                        <button
                          className="mr-auto text-xs text-gray-400 hover:text-gray-600 border border-gray-300 rounded px-2 py-0.5 bg-white"
                          title="סמן כטופל והסר"
                          onClick={() => setGenResult(prev => {
                            const updated = { ...prev, preferenceConflicts: (prev.preferenceConflicts || []).filter(c => c.userId !== pc.userId) };
                            localStorage.setItem('lastGenResult', JSON.stringify(updated));
                            return updated;
                          })}>✓ טופל</button>
                      </div>

                      {/* Stats for requested user */}
                      {stats && (
                        <div className="bg-white border border-orange-200 rounded-lg px-3 py-1.5 text-xs inline-block">
                          <div className="font-semibold text-gray-700">{pc.userName}</div>
                          <div>שובץ: {stats.assignedSlots}/{stats.totalSlots} ימים</div>
                          {stats.unassignedDays?.length > 0 && <div className="text-red-600">ללא חדר: {stats.unassignedDays.join(', ')}</div>}
                          {stats.assignedRooms?.length > 0 && <div className="text-gray-500">חדרים: {stats.assignedRooms.join(', ')}</div>}
                        </div>
                      )}

                      {/* Blockers list — each with a displace button */}
                      {blockers.length > 0 && (
                        <div className="space-y-1">
                          <p className="text-xs text-gray-500 font-medium">תופסי החדר בשעות הרצויות:</p>
                          {blockers.map((bl, bi) => {
                            const blStats = genResult.userStats?.[bl.userId];
                            const displaceKey = `${i}-${bi}`;
                            return (
                              <div key={bi} className="flex flex-wrap items-center gap-2 bg-white border border-orange-100 rounded-lg px-3 py-1.5">
                                <div className="flex-1 text-xs">
                                  <span className="font-semibold">{bl.userName}</span>
                                  {bl.day !== undefined && <span className="text-gray-500"> — יום {DAYS[bl.day]} {bl.start}–{bl.end}</span>}
                                  {blStats && <span className="text-gray-400 mr-1">({blStats.assignedSlots}/{blStats.totalSlots} ימים)</span>}
                                </div>
                                <button
                                  className="btn text-xs bg-red-50 border border-red-300 text-red-700 hover:bg-red-100 shrink-0"
                                  disabled={resolving === displaceKey}
                                  onClick={async () => {
                                    if (!confirm(`להסיר את ${bl.userName} ולשבץ את ${pc.userName} בחדר ${pc.wantedRoomName}?`)) return;
                                    await resolvePreference('displace', {
                                      userId: pc.userId,
                                      blockerUserId: bl.userId,
                                      roomId: room?.id,
                                      day: bl.day,
                                      start: bl.start,
                                      end: bl.end,
                                    }, displaceKey, pc.userId);
                                  }}>
                                  {resolving === displaceKey ? '...' : `הסר ${bl.userName} ושבץ ${pc.userName}`}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Partial split options */}
                      {pc.partialOptions?.length > 0 && (
                        <div className="border-t border-orange-200 pt-2 space-y-1">
                          <p className="text-xs text-gray-500 font-medium">שיבוץ חלקי בחדר המועדף:</p>
                          {pc.partialOptions.map((opt, oi) => (
                            <button key={oi}
                              className="btn text-xs bg-green-50 border border-green-300 text-green-800 hover:bg-green-100 w-full text-right"
                              onClick={async () => {
                                try {
                                  await api.post('/assignments/apply-suggestion', {
                                    action: { type: 'pref_partial', conflictUserId: pc.userId, conflictUserName: pc.userName, assignedRoomId: pc.assignedRoomId, day: opt.day, parts: opt.parts },
                                  });
                                  setGenResult(prev => {
                                    if (!prev) return prev;
                                    const updated = { ...prev, preferenceConflicts: (prev.preferenceConflicts || []).filter(c => c.userId !== pc.userId), applyMsg: 'שיבוץ חלקי הוחל בהצלחה' };
                                    localStorage.setItem('lastGenResult', JSON.stringify(updated));
                                    return updated;
                                  });
                                  load();
                                } catch (e) { setGenResult(prev => ({ ...prev, applyError: 'שגיאה: ' + (e.response?.data?.error || e.message) })); }
                              }}>
                              ✅ {DAYS[opt.day]}: {opt.parts.map(p => `${p.roomName} ${p.start}–${p.end}`).join(' | ')}
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Notify employee of rejection */}
                      <div className="border-t border-orange-200 pt-2 space-y-1">
                        <p className="text-xs text-gray-500 font-medium">שלח הודעה ל{pc.userName}:</p>
                        <div className="flex gap-2 flex-wrap items-start">
                          <textarea
                            rows={2}
                            className="input flex-1 text-xs min-w-[180px]"
                            value={notifyMsgs[pc.userId] ?? `שיבוצך לחדר ${pc.wantedRoomName} לא אושר — שובצת בחדר ${pc.assignedRoomName || 'אחר'}`}
                            onChange={e => setNotifyMsgs(prev => ({ ...prev, [pc.userId]: e.target.value }))}
                          />
                          <button
                            className="btn text-xs bg-orange-100 border border-orange-300 text-orange-800 hover:bg-orange-200 shrink-0"
                            disabled={resolving === notifyKey}
                            onClick={async () => {
                              await resolvePreference('notify', {
                                userId: pc.userId,
                                roomId: room?.id,
                                message: notifyMsgs[pc.userId] ?? `שיבוצך לחדר ${pc.wantedRoomName} לא אושר — שובצת בחדר ${pc.assignedRoomName || 'אחר'}`,
                              }, notifyKey, pc.userId);
                            }}>
                            {resolving === notifyKey ? '...' : '📨 שלח הודעה'}
                          </button>
                        </div>
                      </div>

                      {/* Assign together (fallback) */}
                      {pc.slots?.length > 0 && (
                        <div className="flex gap-2 flex-wrap">
                          {pc.slots.map((s, k) => {
                            if (!room) return null;
                            return (
                              <button key={k} className="btn btn-ghost text-xs border border-orange-300 text-orange-700 hover:bg-orange-100"
                                onClick={() => assignTogether(pc.userId, room.id, s.day_of_week, s.start_time, s.end_time, pc.userName, pc.wantedRoomName)}>
                                שבץ יחד ביום {DAYS[s.day_of_week]} {s.start_time}–{s.end_time}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {!isPanelVisible('preference', genResult.preferenceConflicts?.filter(pc => !pc.type).length) && (genResult.preferenceConflicts?.filter(pc => !pc.type).length || 0) > 0 && (
              <button className="mt-2 text-xs text-blue-600 hover:underline" onClick={() => undismissPanel('preference')}>↩ הצג חדר מועדף תפוס ({genResult.preferenceConflicts.filter(pc => !pc.type).length})</button>
            )}
            {/* Role constraint conflicts — fixed-room requirement could not be met */}
            {isPanelVisible('roleConstraint', genResult.roleConstraintConflicts?.length) && (
              <div className="mt-4 space-y-3">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-red-700">🔒 אי-עמידה בדרישת חדר קבוע לפי תפקיד ({genResult.roleConstraintConflicts.length})</p>
                  <button className="mr-auto text-gray-400 hover:text-gray-700 text-xl leading-none" title="סגור" onClick={() => dismissPanel('roleConstraint', genResult.roleConstraintConflicts.length)}>×</button>
                </div>
                {genResult.roleConstraintConflicts.filter(rc => alertFilter(rc.userName)).map((rc, i) => {
                  const roleLabel = rc.role === 'art_therapist' ? 'מטפל/ת באמנות' : rc.role === 'clinical_intern' ? 'מתמחה קליני' : rc.role;
                  const constraintMsg = rc.constraintType === 'min_fixed_days'
                    ? `לא ניתן למצוא חדר קבוע לפחות ל-${rc.requiredFixedDays} ימים`
                    : 'לא ניתן למצוא חדר קבוע לימים הנדרשים';
                  return (
                    <div key={i} className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{rc.userName}</span>
                        <span className="text-xs bg-red-100 border border-red-300 text-red-700 px-2 py-0.5 rounded">{roleLabel}</span>
                        <span className="text-red-700 text-xs">{constraintMsg}</span>
                        <button
                          className="mr-auto text-xs text-gray-400 hover:text-gray-600 border border-gray-300 rounded px-2 py-0.5 bg-white"
                          onClick={() => setGenResult(prev => {
                            const updated = { ...prev, roleConstraintConflicts: (prev.roleConstraintConflicts || []).filter((_, j) => j !== i) };
                            localStorage.setItem('lastGenResult', JSON.stringify(updated));
                            return updated;
                          })}>✓ טופל</button>
                      </div>
                      {/* Available rooms per day */}
                      <div className="space-y-1">
                        <p className="text-xs text-gray-500 font-medium">חדרים פנויים לפי יום:</p>
                        {rc.availablePerDay.map((d, di) => (
                          <div key={di} className="text-xs flex gap-2 flex-wrap">
                            <span className="font-medium text-gray-700 min-w-[40px]">{d.dayName}:</span>
                            {d.freeRooms.length > 0
                              ? d.freeRooms.map(r => <span key={r.id} className="bg-white border border-gray-200 rounded px-1.5 py-0.5">{r.name}</span>)
                              : <span className="text-red-500">אין חדר פנוי</span>}
                          </div>
                        ))}
                      </div>
                      {/* Rooms free across ALL required days */}
                      {rc.candidateRooms?.length > 0 && (
                        <div className="text-xs bg-green-50 border border-green-200 rounded px-3 py-1.5">
                          <span className="font-medium text-green-800">✓ חדרים פנויים בכל הימים הנדרשים: </span>
                          {rc.candidateRooms.map(r => r.name).join(', ')}
                          <span className="text-green-700 mr-1"> — ניתן לשבץ ידנית</span>
                        </div>
                      )}
                      <p className="text-xs text-gray-400">לפתרון: השתמש ב"הוסף שיבוץ ידני" ובחר חדר קבוע לכל ימי העבודה</p>
                    </div>
                  );
                })}
              </div>
            )}

            {!isPanelVisible('roleConstraint', genResult.roleConstraintConflicts?.length) && (genResult.roleConstraintConflicts?.length || 0) > 0 && (
              <button className="mt-2 text-xs text-blue-600 hover:underline" onClick={() => undismissPanel('roleConstraint')}>↩ הצג אי-עמידה בדרישת חדר קבוע ({genResult.roleConstraintConflicts.length})</button>
            )}

            {isPanelVisible('artTherapistRooms', genResult.artTherapistRoomWarnings?.length) && (
              <div className="mt-4 space-y-3">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-amber-700">🎨 מטפלות באמנות שלא שובצו בחדר מתאים ({genResult.artTherapistRoomWarnings.length})</p>
                  <button className="mr-auto text-gray-400 hover:text-gray-700 text-xl leading-none" title="סגור" onClick={() => dismissPanel('artTherapistRooms', genResult.artTherapistRoomWarnings.length)}>×</button>
                </div>
                {genResult.artTherapistRoomWarnings.map((w, i) => {
                  const DAYS_HE = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי'];
                  return (
                    <div key={i} className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-sm space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{w.userName}</span>
                        <span className="text-amber-800 text-xs">שובץ ל-<strong>{w.assignedRoomName}</strong> (חדר לא מתאים לטיפול באמנות)</span>
                        <button
                          className="mr-auto text-xs text-gray-400 hover:text-gray-600 border border-gray-300 rounded px-2 py-0.5 bg-white"
                          onClick={() => setGenResult(prev => {
                            const updated = { ...prev, artTherapistRoomWarnings: (prev.artTherapistRoomWarnings || []).filter((_, j) => j !== i) };
                            localStorage.setItem('lastGenResult', JSON.stringify(updated));
                            return updated;
                          })}>✓ טופל</button>
                      </div>
                      <div className="text-xs text-gray-600">
                        ימים: {w.slots.map(s => `${DAYS_HE[s.day_of_week]} ${s.start_time}–${s.end_time}`).join(', ')}
                      </div>
                      {w.artTherapyRoomsAvailable?.length > 0 && (
                        <div className="text-xs bg-green-50 border border-green-200 rounded px-3 py-1.5">
                          <span className="font-medium text-green-800">חדרים מתאימים לטיפול באמנות: </span>
                          {w.artTherapyRoomsAvailable.map(r => r.name).join(', ')}
                          <span className="text-green-700 mr-1"> — ניתן לשבץ ידנית</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {!isPanelVisible('artTherapistRooms', genResult.artTherapistRoomWarnings?.length) && (genResult.artTherapistRoomWarnings?.length || 0) > 0 && (
              <button className="mt-2 text-xs text-blue-600 hover:underline" onClick={() => undismissPanel('artTherapistRooms')}>↩ הצג מטפלות באמנות בחדר לא מתאים ({genResult.artTherapistRoomWarnings.length})</button>
            )}

            {isPanelVisible('assignmentTrace', genResult.assignmentTrace?.filter(t => t.wanted && t.result !== 'got_wanted').length) && (
              <div className="mt-4">
                <div className="flex items-center gap-2 mb-2">
                  <p className="text-sm font-semibold text-gray-700">🔍 מעקב שיבוצים — עובדים שלא קיבלו את החדר הרצוי:</p>
                  <button className="mr-auto text-gray-400 hover:text-gray-700 text-xl leading-none" title="סגור" onClick={() => dismissPanel('assignmentTrace', genResult.assignmentTrace.filter(t => t.wanted && t.result !== 'got_wanted').length)}>×</button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-gray-100 text-right">
                        <th className="border border-gray-200 px-2 py-1">עובד</th>
                        <th className="border border-gray-200 px-2 py-1">רצה</th>
                        <th className="border border-gray-200 px-2 py-1">קיבל</th>
                        <th className="border border-gray-200 px-2 py-1">חסום ע"י</th>
                      </tr>
                    </thead>
                    <tbody>
                      {genResult.assignmentTrace.filter(t => t.wanted && t.result !== 'got_wanted').map((t, i) => (
                        <tr key={i} className={t.result === 'unassigned' ? 'bg-red-50' : 'hover:bg-gray-50'}>
                          <td className="border border-gray-200 px-2 py-1 font-medium">{t.userName}</td>
                          <td className="border border-gray-200 px-2 py-1 text-blue-700">
                            {t.wanted}
                            <span className="text-gray-400 mr-1">({t.wantedType === 'preferred' ? 'מועדף' : 'נוכחי'})</span>
                          </td>
                          <td className="border border-gray-200 px-2 py-1">
                            {t.gotRoom
                              ? <span className="text-green-700">{t.gotRoom}</span>
                              : <span className="text-red-600 font-medium">לא שובץ</span>}
                          </td>
                          <td className="border border-gray-200 px-2 py-1 text-gray-600">
                            {t.blockedReasons?.length > 0
                              ? t.blockedReasons.map((b, j) => <span key={j} className="mr-2">{b.day}: {b.blockedBy}</span>)
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {!isPanelVisible('assignmentTrace', genResult.assignmentTrace?.filter(t => t.wanted && t.result !== 'got_wanted').length) && (genResult.assignmentTrace?.filter(t => t.wanted && t.result !== 'got_wanted').length || 0) > 0 && (
              <button className="mt-2 text-xs text-blue-600 hover:underline" onClick={() => undismissPanel('assignmentTrace')}>↩ הצג מעקב שיבוצים ({genResult.assignmentTrace.filter(t => t.wanted && t.result !== 'got_wanted').length})</button>
            )}
            {(() => {
              const todayStr = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; })();
              const futureConflicts = (genResult.guestConflicts || []).filter(gc => gc.date >= todayStr);
              if (!isPanelVisible('guestConflicts', futureConflicts.length)) return futureConflicts.length > 0 ? (
                <button className="mt-2 text-xs text-blue-600 hover:underline" onClick={() => undismissPanel('guestConflicts')}>↩ הצג התנגשויות עם אורחים ({futureConflicts.length})</button>
              ) : null;
              return (
                <div className="mt-4">
                  <div className="flex items-center gap-2 mb-2">
                    <p className="text-sm font-semibold text-purple-800">⚠️ התנגשויות עתידיות עם שיבוצי אורחים / חד-פעמיים — יש לבדוק ולסדר ידנית:</p>
                    <button className="mr-auto text-gray-400 hover:text-gray-700 text-xl leading-none" title="סגור" onClick={() => dismissPanel('guestConflicts', futureConflicts.length)}>×</button>
                  </div>
                  <div className="space-y-1">
                    {futureConflicts.filter(gc => alertFilter(gc.permUserName) || alertFilter(gc.guestName)).map((gc, i) => (
                      <div key={i} className="text-xs bg-purple-50 border border-purple-200 rounded-lg px-3 py-2">
                        <span className="font-medium">{gc.permUserName}</span> משובץ קבוע ב<span className="font-medium">{gc.roomName}</span> כל יום {gc.dayName} ({gc.permStart}–{gc.permEnd})
                        {' — '}אך <span className="font-medium">{gc.guestName}</span> {gc.type === 'guest' ? 'שובץ כאורח' : 'קיבל אישור'} לאותו חדר בתאריך <span className="font-medium">{gc.date}</span> ({gc.guestStart}–{gc.guestEnd})
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Room wish mismatches — informational report */}
            {isPanelVisible('wishMismatches', genResult.roomWishMismatches?.length) && (
              <div className="mt-4 border border-blue-200 rounded-xl p-3 bg-blue-50">
                <div className="flex items-center gap-2 mb-2">
                  <p className="font-semibold text-blue-800">💡 עובדים הרשומים בחדר שאינו החדר המבוקש ({genResult.roomWishMismatches.length})</p>
                  <button className="mr-auto text-gray-400 hover:text-gray-700 text-xl leading-none" title="סגור" onClick={() => dismissPanel('wishMismatches', genResult.roomWishMismatches.length)}>×</button>
                </div>
                <div className="space-y-1">
                  {genResult.roomWishMismatches.filter(m => alertFilter(m.userName)).map((m, i) => (
                    <div key={i} className={`text-xs rounded-lg px-3 py-2 flex flex-wrap gap-x-3 items-start ${m.canMove ? 'bg-green-50 border border-green-200' : 'bg-orange-50 border border-orange-200'}`}>
                      <span className="font-medium">{m.userName}</span>
                      <span className="text-gray-500">יום {m.dayName} {m.start}–{m.end}</span>
                      <span>חדר נוכחי: <span className="font-medium">{m.currentRoomName}</span></span>
                      <span>מבוקש: <span className="font-medium">{m.preferredRoomName}</span></span>
                      {m.canMove
                        ? (m.assignmentId
                            ? <button
                                className="btn btn-primary text-xs px-2 py-0.5 ml-auto"
                                onClick={async () => {
                                  if (!confirm(`להעביר את ${m.userName} מ-${m.currentRoomName} ל-${m.preferredRoomName} (יום ${m.dayName} ${m.start}–${m.end})?`)) return;
                                  try {
                                    await api.put(`/assignments/${m.assignmentId}`, { room_id: m.preferredRoomId, start_time: m.start, end_time: m.end, ...(draftMode ? { source: 'draft' } : {}) });
                                    setGenResult(prev => ({
                                      ...prev,
                                      roomWishMismatches: prev.roomWishMismatches.filter(x => x.assignmentId !== m.assignmentId),
                                    }));
                                    load();
                                  } catch (e) {
                                    alert('שגיאה: ' + (e.response?.data?.error || e.message));
                                  }
                                }}
                              >✅ העבר לחדר המבוקש</button>
                            : <span className="text-blue-600 text-xs">✅ ניתן להעביר — הפעל אלגוריתם מחדש לאישור</span>
                          )
                        : <span className="text-orange-700">⛔ תפוס ע"י: {m.blockedBy.join(', ')}</span>
                      }
                    </div>
                  ))}
                </div>
              </div>
            )}
            {!isPanelVisible('wishMismatches', genResult.roomWishMismatches?.length) && (genResult.roomWishMismatches?.length || 0) > 0 && (
              <button className="mt-2 text-xs text-blue-600 hover:underline" onClick={() => undismissPanel('wishMismatches')}>↩ הצג עובדים לא בחדר המבוקש ({genResult.roomWishMismatches.length})</button>
            )}

            {/* Multi-room suggestions */}
            {isPanelVisible('multiRoom', genResult.multiRoomSuggestions?.length) && (genResult.multiRoomSuggestions?.length || 0) > 0 && (
              <div className="mt-4 border border-yellow-300 rounded-xl p-3 bg-yellow-50">
                <div className="flex items-center gap-2 mb-2">
                  <p className="font-semibold text-yellow-800">🔀 עובדים המשובצים ביותר מחדר אחד ({genResult.multiRoomSuggestions.length})</p>
                  <button className="mr-auto text-gray-400 hover:text-gray-700 text-xl leading-none" title="סגור" onClick={() => dismissPanel('multiRoom', genResult.multiRoomSuggestions.length)}>×</button>
                </div>
                <div className="space-y-1">
                  {genResult.multiRoomSuggestions.filter(s => alertFilter(s.userName)).map((s, i) => (
                    <div key={i} className="text-xs bg-white border border-yellow-200 rounded-lg px-3 py-2">
                      <span className="font-medium">{s.userName}</span>
                      <span className="text-gray-500 mr-2">שובץ ל: {s.currentRooms.join(', ')}</span>
                      {s.candidateRooms.length > 0
                        ? <span className="text-green-700">· לאיחוד לחדר אחד ניתן להעביר ל: {s.candidateRooms.map(r => r.name).join(', ')}</span>
                        : <span className="text-red-600">· לא נמצא חדר פנוי בכל ימיו לאיחוד</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {!isPanelVisible('multiRoom', genResult.multiRoomSuggestions?.length) && (genResult.multiRoomSuggestions?.length || 0) > 0 && (
              <button className="mt-2 text-xs text-blue-600 hover:underline" onClick={() => undismissPanel('multiRoom')}>↩ הצג עובדים המשובצים ביותר מחדר ({genResult.multiRoomSuggestions.length})</button>
            )}

            {/* Multi-unassigned warnings */}
            {isPanelVisible('multiUnassigned', genResult.multiUnassignedWarnings?.length) && (genResult.multiUnassignedWarnings?.length || 0) > 0 && (
              <div className="mt-4 border border-red-300 rounded-xl p-3 bg-red-50">
                <div className="flex items-center gap-2 mb-2">
                  <p className="font-semibold text-red-800">❌ עובדים עם 2 ימים ומעלה ללא שיבוץ ({genResult.multiUnassignedWarnings.length})</p>
                  <button className="mr-auto text-gray-400 hover:text-gray-700 text-xl leading-none" title="סגור" onClick={() => dismissPanel('multiUnassigned', genResult.multiUnassignedWarnings.length)}>×</button>
                </div>
                <div className="space-y-1">
                  {genResult.multiUnassignedWarnings.filter(w => alertFilter(w.userName)).map((w, i) => (
                    <div key={i} className="text-xs bg-white border border-red-200 rounded-lg px-3 py-2">
                      <span className="font-medium">{w.userName}</span>
                      <span className="text-gray-600 mr-2">— ימים ללא שיבוץ: {w.unassignedDays.join(', ')}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {!isPanelVisible('multiUnassigned', genResult.multiUnassignedWarnings?.length) && (genResult.multiUnassignedWarnings?.length || 0) > 0 && (
              <button className="mt-2 text-xs text-blue-600 hover:underline" onClick={() => undismissPanel('multiUnassigned')}>↩ הצג עובדים ללא שיבוץ ב-2 ימים+ ({genResult.multiUnassignedWarnings.length})</button>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-2 mb-3 items-center">
          <button className={`btn text-sm ${viewMode==='grid' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setViewMode('grid')}>רשת שבועית</button>
          <button className={`btn text-sm ${viewMode==='day' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setViewMode('day')}>לפי יום</button>
          <button className={`btn text-sm ${viewMode==='employee' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setViewMode('employee')}>לפי עובד</button>
          <input
            className="input w-44 text-sm mr-auto"
            placeholder="חיפוש עובד..."
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>
      </div>

      {/* Grid view — rooms × days */}
      {viewMode === 'grid' && (
        <div className="card overflow-x-auto">
          {/* Week navigation */}
          <div className="flex items-center gap-3 mb-3">
            <button className="btn btn-ghost px-2 py-1 text-sm" onClick={() => setWeekOffset(w => w - 1)}>◀ שבוע קודם</button>
            <span className="text-sm font-medium text-gray-700">
              {weekDates[0].slice(5).split('-').reverse().join('/')} – {weekDates[5].slice(5).split('-').reverse().join('/')}
              {weekOffset === 0 && <span className="mr-2 text-xs text-blue-600">(השבוע)</span>}
            </span>
            <button className="btn btn-ghost px-2 py-1 text-sm" onClick={() => setWeekOffset(w => w + 1)}>שבוע הבא ▶</button>
            {weekOffset !== 0 && <button className="btn btn-ghost px-2 py-1 text-xs text-blue-600" onClick={() => setWeekOffset(0)}>חזור להיום</button>}
          </div>
          {/* Missing schedules panel */}
          {(() => {
            const EXCLUDED_ROLES = ['secretary', 'admin'];
            const missingSchedule = users.filter(u =>
              !EXCLUDED_ROLES.includes(u.role) &&
              !schedules.some(s => s.user_id === u.id)
            );
            if (missingSchedule.length === 0) return null;
            if (!isPanelVisible('missingSchedules', missingSchedule.length)) return (
              <button className="mb-2 text-xs text-amber-700 hover:underline" onClick={() => undismissPanel('missingSchedules')}>↩ הצג עובדים ללא לוח זמנים ({missingSchedule.length})</button>
            );
            return (
              <div className="mb-3 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2 text-sm">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-semibold text-amber-800">📋 עובדים שטרם מילאו לוח זמנים ({missingSchedule.length}):</span>
                  <button className="text-gray-400 hover:text-gray-700 text-xl leading-none" title="סגור" onClick={() => dismissPanel('missingSchedules', missingSchedule.length)}>×</button>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-gray-700">
                  {missingSchedule.map(u => (
                    <span key={u.id} className="whitespace-nowrap">{u.name}</span>
                  ))}
                </div>
              </div>
            );
          })()}
          {/* Absence bar */}
          {weeklyOneTime.absences.length > 0 && (() => {
            const byDay = DAYS.map((_, i) => weeklyOneTime.absences.filter(a => a.day_of_week === i && a.role !== 'art_therapist' && !a.start_time));
            const daysWithAbsences = byDay.map((abs, i) => abs.length > 0 ? { day: i, abs } : null).filter(Boolean);
            return (
              <div className="mb-3 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-sm flex flex-wrap gap-x-4 gap-y-1 items-start">
                <span className="font-semibold text-red-700 shrink-0">🚫 נעדרים השבוע:</span>
                {daysWithAbsences.map(({ day, abs }) => (
                  <span key={day} className="text-gray-700">
                    <span className="font-medium text-gray-500 ml-1">{DAYS[day]}:</span>
                    {abs.map((a, i) => (
                      <span key={a.id} className="relative inline-block">
                        {i > 0 && <span className="text-gray-400">, </span>}
                        {a.notes ? (
                          <>
                            <button
                              className="font-bold text-red-700 underline decoration-dotted hover:text-red-900 mx-0.5"
                              onClick={() => setAbsenceNoteId(absenceNoteId === a.id ? null : a.id)}>
                              {a.user_name}
                            </button>
                            {absenceNoteId === a.id && (
                              <span className="absolute right-0 top-6 z-20 bg-white border border-red-300 rounded-lg shadow-lg px-3 py-2 text-xs text-gray-700 w-52 whitespace-pre-wrap">
                                <span className="font-semibold block mb-1">סיבת היעדרות:</span>
                                {a.notes}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="mx-0.5">{a.user_name}</span>
                        )}
                      </span>
                    ))}
                  </span>
                ))}
              </div>
            );
          })()}
          {/* Legend */}
          <div className="flex gap-3 mb-2 text-xs flex-wrap">
            <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-blue-100 border border-blue-300 inline-block"></span>שיבוץ קבוע</span>
            <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-orange-100 border border-orange-400 inline-block"></span>שיבוץ חד-פעמי</span>
            <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-gray-100 border border-gray-300 inline-block"></span>היעדרות</span>
          </div>
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-gray-100">
                <th className="border border-gray-300 px-2 py-2 text-right font-semibold min-w-[70px]">חדר</th>
                {DAYS.map((d, i) => (
                  <th key={i} className="border border-gray-300 px-2 py-2 text-center font-semibold min-w-[110px]">
                    <div>{d}</div>
                    <div className="font-normal text-gray-500">{weekDates[i].slice(5).split('-').reverse().join('/')}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rooms.filter(r => r.is_active !== false).sort((a, b) => {
                  const n = x => parseInt((x.name || '').match(/\d+/)?.[0] ?? '999');
                  return n(a) - n(b);
                })
                .filter(room => !search || assignments.some(a => a.room_id === room.id && a.user_name?.includes(search))
                  || weeklyOneTime.oneTime.some(a => a.room_id === room.id && a.user_name?.includes(search)))
                .map(room => (
                <tr key={room.id} className="hover:bg-gray-50">
                  <td className="border border-gray-300 px-2 py-1 font-semibold text-gray-700 whitespace-nowrap">{room.name}</td>
                  {DAYS.map((_, dayIdx) => {
                    const date = weekDates[dayIdx];
                    const permSlots = assignments
                      .filter(a => a.room_id === room.id && a.day_of_week === dayIdx)
                      .sort((a, b) => a.start_time.localeCompare(b.start_time));
                    const otSlots = weeklyOneTime.oneTime
                      .filter(a => a.room_id === room.id && a.day_of_week === dayIdx)
                      .sort((a, b) => (a.start_time||'').localeCompare(b.start_time||''));
                    const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
                    const dayAbsences = weeklyOneTime.absences.filter(a => a.day_of_week === dayIdx);
                    const slotFullyAbsent = (userId, slotStart, slotEnd) =>
                      dayAbsences.some(a => +a.user_id === +userId && (
                        !a.start_time ? true
                          : toMin(a.start_time) <= toMin(slotStart) && toMin(a.end_time) >= toMin(slotEnd)
                      ));
                    const slotPartialAbsent = (userId, slotStart, slotEnd) =>
                      dayAbsences.find(a => +a.user_id === +userId && a.start_time &&
                        toMin(a.start_time) < toMin(slotEnd) && toMin(a.end_time) > toMin(slotStart) &&
                        !(toMin(a.start_time) <= toMin(slotStart) && toMin(a.end_time) >= toMin(slotEnd))
                      ) || null;
                    // Returns the one-time booking that freed this user from this room (swap/library/meeting/mamod)
                    const getSwapEntry = (userId, roomId, slotStart, slotEnd) =>
                      weeklyOneTime.oneTime.find(a =>
                        a.user_id === userId &&
                        a.original_room_id === roomId &&
                        a.specific_date === date &&
                        toMin(a.start_time) < toMin(slotEnd) && toMin(a.end_time) > toMin(slotStart)
                      ) || null;
                    return (
                      <td key={dayIdx} className="border border-gray-300 px-1 py-1 align-top">
                        {/* Permanent assignments */}
                        {permSlots.map(a => {
                          const highlighted = search && a.user_name?.includes(search);
                          const isAbsent = slotFullyAbsent(a.user_id, a.start_time, a.end_time);
                          const partialAbsence = !isAbsent ? slotPartialAbsent(a.user_id, a.start_time, a.end_time) : null;
                          const swapEntry = !isAbsent ? getSwapEntry(a.user_id, room.id, a.start_time, a.end_time) : null;
                          const SWAP_ICONS = { library_request: '📚', meeting_request: '👥', mamod_request: '🏥', room_swap: '🔄' };
                          if (isAbsent) return (
                            <div key={a.id} className="border rounded px-1.5 py-0.5 mb-0.5 bg-gray-50 border-gray-300">
                              <div className="flex items-start justify-between gap-0.5">
                                <div className="font-medium leading-tight flex-1 text-gray-400 italic line-through">{a.user_name}</div>
                              </div>
                              <div className="text-gray-400 leading-tight italic">🚫 נעדר/ת</div>
                            </div>
                          );
                          if (swapEntry) {
                            const isFullSwap = toMin(swapEntry.start_time) <= toMin(a.start_time) && toMin(swapEntry.end_time) >= toMin(a.end_time);
                            if (isFullSwap) return (
                              <div key={a.id} className="border rounded px-1.5 py-0.5 mb-0.5 bg-gray-50 border-gray-300">
                                <div className="font-medium leading-tight text-gray-400 italic line-through">{a.user_name}</div>
                                <div className="text-gray-400 leading-tight italic text-xs">
                                  {SWAP_ICONS[swapEntry.request_type] || '🔄'} {swapEntry.start_time}–{swapEntry.end_time}
                                </div>
                              </div>
                            );
                            // Partial swap: employee is still in their room for most of the slot
                            return (
                              <div key={a.id} className={`border rounded px-1.5 py-0.5 mb-0.5 ${highlighted ? 'bg-yellow-100 border-yellow-400' : 'bg-blue-50 border-blue-200'}`}>
                                <div className={`font-medium leading-tight ${highlighted ? 'text-yellow-900' : 'text-blue-900'}`}>{a.user_name}</div>
                                <div className="text-gray-500 leading-tight">{a.start_time}–{a.end_time}</div>
                                <div className="text-orange-600 leading-tight text-xs">{SWAP_ICONS[swapEntry.request_type] || '🔄'} {swapEntry.start_time}–{swapEntry.end_time}</div>
                              </div>
                            );
                          }
                          return (
                            <div key={a.id} className={`border rounded px-1.5 py-0.5 mb-0.5 ${highlighted ? 'bg-yellow-100 border-yellow-400' : a.is_guest ? 'bg-teal-50 border-teal-300' : 'bg-blue-50 border-blue-200'}`}>
                              <div className="flex items-start justify-between gap-0.5">
                                <div className={`font-medium leading-tight flex-1 ${highlighted ? 'text-yellow-900' : a.is_guest ? 'text-teal-900' : 'text-blue-900'}`}>{a.user_name}{a.is_guest && ' 👤'}</div>
                                {!readOnly && (
                                  <div className="flex gap-0.5 shrink-0">
                                    <button onClick={() => { setEditingSlot({ id: a.id, user_name: a.user_name, room_name: a.room_name, room_id: a.room_id, day: a.day_of_week }); setEditForm({ start_time: a.start_time, end_time: a.end_time, room_id: a.room_id }); }} className="flex items-center justify-center w-4 h-4 bg-blue-400 hover:bg-blue-600 text-white rounded text-xs leading-none" title="ערוך שעות">✎</button>
                                    <button onClick={() => deleteAssignment(a.id)} className="flex items-center justify-center w-4 h-4 bg-red-400 hover:bg-red-600 text-white rounded text-xs leading-none" title="מחק">×</button>
                                  </div>
                                )}
                              </div>
                              <div className="text-gray-500 leading-tight">{a.start_time}–{a.end_time}</div>
                              {partialAbsence && <div className="text-red-400 leading-tight text-xs">⚠️ נעדר/ת חלקית {partialAbsence.start_time}–{partialAbsence.end_time}</div>}
                            </div>
                          );
                        })}
                        {/* One-time assignments */}
                        {otSlots.map(a => {
                          const highlighted = search && a.user_name?.includes(search);
                          const typeLabel = a.request_type === 'room_swap' ? '🔄' : a.request_type === 'library_request' ? '📚' : a.request_type === 'meeting_request' ? '👥' : '📅';
                          return (
                            <div key={`ot-${a.id}`} className={`border rounded px-1.5 py-0.5 mb-0.5 ${highlighted ? 'bg-yellow-100 border-yellow-400' : 'bg-orange-50 border-orange-400'}`}>
                              <div className="flex items-start justify-between gap-0.5">
                                <div className={`font-medium leading-tight flex-1 ${highlighted ? 'text-yellow-900' : 'text-orange-900'}`}>{typeLabel} {a.user_name}</div>
                                {(!readOnly || ['library_request','meeting_request','mamod_request'].includes(a.request_type)) && (
                                  <button onClick={() => deleteOneTime(a.id, `${a.user_name} ${a.start_time}–${a.end_time}`, a.is_guest)} className="flex items-center justify-center w-4 h-4 bg-red-400 hover:bg-red-600 text-white rounded text-xs leading-none" title="מחק">×</button>
                                )}
                              </div>
                              <div className="text-orange-700 leading-tight">{a.start_time}–{a.end_time}</div>
                              {a.swap_reason && <div className="text-orange-600 leading-tight truncate" title={a.swap_reason}>💬 {a.swap_reason}</div>}
                            </div>
                          );
                        })}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Day view */}
      {viewMode === 'day' && (
        <div className="card">
          <div className="flex gap-2 mb-4 flex-wrap">
            {DAYS.map((d, i) => (
              <button key={i} onClick={() => setSelectedDay(i)}
                className={`btn text-sm ${selectedDay === i ? 'btn-primary' : 'btn-ghost'}`}>
                {d} <span className="mr-1 text-xs opacity-70">({byDay[i].length})</span>
              </button>
            ))}
          </div>
          <h3 className="font-semibold mb-3 text-gray-700">יום {DAYS[selectedDay]} — {byDay[selectedDay].length} שיבוצים</h3>
          {byDay[selectedDay].length === 0 ? (
            <p className="text-gray-400 text-sm">אין שיבוצים ביום זה</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="tbl">
                <thead><tr><th>חדר</th><th>עובד</th><th>תפקיד</th><th>משעה</th><th>עד שעה</th><th></th></tr></thead>
                <tbody>
                  {byDay[selectedDay].filter(a => !search || a.user_name?.includes(search)).sort((a,b) => {
                    const n = x => parseInt((x.room_name || '').match(/\d+/)?.[0] ?? '999');
                    return n(a) - n(b);
                  }).map(a => (
                    <tr key={a.id} className={search && a.user_name?.includes(search) ? 'bg-yellow-50' : ''}>
                      <td className="font-medium">{a.room_name}</td>
                      <td>{a.user_name}</td>
                      <td><span className={`badge ${ROLE_COLORS[a.role]||'badge-gray'}`}>{ROLES[a.role]}</span></td>
                      <td>{a.start_time}</td>
                      <td>{a.end_time}</td>
                      {!readOnly && (
                        <td className="flex gap-2">
                          <button className="text-blue-500 hover:text-blue-700 text-xs" onClick={() => { setEditingSlot({ id: a.id, user_name: a.user_name, room_name: a.room_name, room_id: a.room_id, day: a.day_of_week }); setEditForm({ start_time: a.start_time, end_time: a.end_time, room_id: a.room_id }); }}>ערוך</button>
                          <button className="text-red-500 hover:text-red-700 text-xs" onClick={() => deleteAssignment(a.id)}>מחק</button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Employee view */}
      {viewMode === 'employee' && (
        <div className="card">
          <h3 className="font-semibold mb-3 text-gray-700">שיבוץ לפי עובד</h3>
          <div className="space-y-3">
            {users.filter(u => byEmployee[u.id]?.slots.length > 0 && (!search || u.name.includes(search))).map(u => (
              <div key={u.id} className="border border-gray-200 rounded-lg p-3">
                <div className="flex items-center gap-2 mb-2">
                  <span className="font-medium">{u.name}</span>
                  <span className={`badge ${ROLE_COLORS[u.role]||'badge-gray'}`}>{ROLES[u.role]}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {byEmployee[u.id].slots.sort((a,b)=>a.day_of_week-b.day_of_week).map(a => (
                    <div key={a.id} className="bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 text-xs flex gap-2 items-start">
                      <div>
                        <div className="font-medium text-blue-800">{DAYS[a.day_of_week]}</div>
                        <div>{a.room_name}</div>
                        <div className="text-gray-500">{a.start_time}–{a.end_time}</div>
                      </div>
                      {!readOnly && <button onClick={() => deleteAssignment(a.id)} className="text-red-400 hover:text-red-600 text-base leading-none mt-0.5">×</button>}
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {users.filter(u => !byEmployee[u.id]?.slots.length).length > 0 && (
              <div className="border border-gray-200 rounded-lg p-3 bg-gray-50">
                <p className="text-sm text-gray-500 font-medium mb-2">ללא שיבוץ:</p>
                <div className="flex flex-wrap gap-2">
                  {users.filter(u => !byEmployee[u.id]?.slots.length).map(u => (
                    <span key={u.id} className="badge badge-gray">{u.name}</span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {/* Algorithm debugger per employee */}
      {!readOnly && <div className="card">
        <h3 className="font-semibold mb-3 text-gray-700">🔍 אבחון אלגוריתם לפי עובד</h3>
        <div className="flex gap-3 items-end mb-4">
          <div className="flex-1">
            <label className="label">בחר עובד</label>
            <select className="select" value={debugUserId} onChange={e => { setDebugUserId(e.target.value); setDebugResult(null); }}>
              <option value="">בחר עובד...</option>
              {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </div>
          <button className="btn btn-primary" disabled={!debugUserId || debugLoading}
            onClick={async () => {
              setDebugLoading(true);
              try { const r = await api.get(`/assignments/user-debug/${debugUserId}`, { params: draftMode ? { source: 'draft' } : {} }); setDebugResult(r.data); }
              catch (e) { setDebugResult({ error: e.response?.data?.error || e.message }); }
              finally { setDebugLoading(false); }
            }}>
            {debugLoading ? 'טוען...' : 'בדוק'}
          </button>
        </div>

        {debugResult?.error && <div className="text-red-600 text-sm">{debugResult.error}</div>}

        {debugResult && !debugResult.error && (
          <div className="space-y-4 text-sm">
            {/* Issues */}
            {debugResult.issues.length > 0 && (
              <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3">
                <p className="font-semibold text-yellow-800 mb-1">⚠️ בעיות שזוהו:</p>
                <ul className="space-y-1">
                  {debugResult.issues.map((iss, i) => <li key={i} className="text-yellow-900">• {iss}</li>)}
                </ul>
              </div>
            )}

            {/* Summary row */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[
                { label: 'חדר מועדף', value: debugResult.preferredRoomName || '—', color: debugResult.preferredRoomName ? 'text-blue-700' : 'text-gray-400' },
                { label: 'חדר נוכחי (לפי אלגוריתם)', value: debugResult.currentRoomName || '—', color: debugResult.currentRoomName ? 'text-green-700' : 'text-gray-400' },
                { label: 'Pass 1 אפשרי?', value: debugResult.pass1Eligible ? 'כן ✅' : 'לא ❌', color: debugResult.pass1Eligible ? 'text-green-700' : 'text-red-600' },
                { label: 'מתחרים על חדר מועדף', value: debugResult.othersWantPreferred.join(', ') || 'אין', color: debugResult.othersWantPreferred.length ? 'text-orange-600' : 'text-gray-500' },
              ].map(({ label, value, color }) => (
                <div key={label} className="bg-gray-50 border border-gray-200 rounded-lg p-3">
                  <div className="text-xs text-gray-500 mb-1">{label}</div>
                  <div className={`font-semibold ${color}`}>{value}</div>
                </div>
              ))}
            </div>

            {/* Schedule slots */}
            {debugResult.schedules.length > 0 && (
              <div>
                <p className="font-medium text-gray-700 mb-2">לוח זמנים:</p>
                <table className="tbl">
                  <thead><tr><th>יום</th><th>משעה</th><th>עד</th><th>חדר מועדף</th></tr></thead>
                  <tbody>
                    {debugResult.schedules.map((s, i) => (
                      <tr key={i}>
                        <td>{DAYS[s.day_of_week]}</td>
                        <td>{s.start_time}</td>
                        <td>{s.end_time}</td>
                        <td>{s.preferred_room_name || <span className="text-gray-400">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Current assignments */}
            {debugResult.assignments.length > 0 && (
              <div>
                <p className="font-medium text-gray-700 mb-2">שיבוצים קבועים נוכחיים:</p>
                <table className="tbl">
                  <thead><tr><th>יום</th><th>חדר</th><th>משעה</th><th>עד</th></tr></thead>
                  <tbody>
                    {debugResult.assignments.map((a, i) => (
                      <tr key={i}>
                        <td>{a.day_name}</td>
                        <td className="font-medium">{a.room_name}</td>
                        <td>{a.start_time}</td>
                        <td>{a.end_time}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Also show from last algo run if available */}
            {genResult?.assignmentTrace && (() => {
              const t = genResult.assignmentTrace.find(t => t.userId === +debugUserId);
              if (!t) return null;
              return (
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                  <p className="font-semibold text-blue-800 mb-1">תוצאת הרצת האלגוריתם האחרונה:</p>
                  <div className="text-blue-900">
                    {t.result === 'got_wanted' && <span>✅ קיבל/ה את החדר הרצוי ({t.wanted})</span>}
                    {t.result === 'got_other' && <span>🔄 רצה/תה <b>{t.wanted}</b>, קיבל/ה <b>{t.gotRoom}</b></span>}
                    {t.result === 'unassigned' && <span className="text-red-600">❌ לא שובץ/ה</span>}
                    {t.result === 'no_preference' && <span>ℹ️ ללא העדפה, שובץ/ה ל-<b>{t.gotRoom}</b></span>}
                    {t.blockedReasons?.length > 0 && (
                      <div className="mt-1 text-xs text-blue-700">
                        חסום ע"י: {t.blockedReasons.map((b, i) => <span key={i} className="mr-2">{b.day}: {b.blockedBy}</span>)}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        )}
      </div>}

      {/* Backups */}
      {!readOnly && <div className="card">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-gray-700">💾 גיבויים</h3>
          <div className="flex gap-2">
            <button className="btn btn-ghost text-sm" onClick={async () => {
              try {
                const r = await api.get('/backups/export', { responseType: 'blob' });
                const url = URL.createObjectURL(r.data);
                const a = document.createElement('a');
                const ts = new Date().toISOString().slice(0,19).replace(/[:.]/g,'-');
                a.href = url; a.download = `room-system-backup-${ts}.json`; a.click();
                URL.revokeObjectURL(url);
              } catch { setBackupMsg('❌ שגיאה בהורדה'); setTimeout(() => setBackupMsg(''), 3000); }
            }}>⬇ הורד גיבוי</button>
            <button className="btn btn-ghost text-sm" onClick={async () => {
              try {
                await api.post('/backups', { label: 'manual' });
                setBackupMsg('✅ גיבוי נשמר בשרת');
                const r = await api.get('/backups'); setBackups(r.data);
                setShowBackups(true);
              } catch (e) { setBackupMsg('❌ ' + (e.response?.data?.error || e.message)); }
              setTimeout(() => setBackupMsg(''), 8000);
            }}>שמור בשרת</button>
            <label className="btn btn-ghost text-sm cursor-pointer">
              ⬆ העלה מהמחשב
              <input type="file" accept=".json" className="hidden" onChange={async e => {
                const file = e.target.files?.[0]; if (!file) return;
                const form = new FormData(); form.append('file', file);
                try {
                  await api.post('/backups/upload', form, { headers: { 'Content-Type': 'multipart/form-data' } });
                  setBackupMsg('✅ הגיבוי הועלה — מופיע ברשימה');
                  const r = await api.get('/backups'); setBackups(r.data); setShowBackups(true);
                } catch (e2) { setBackupMsg('❌ ' + (e2.response?.data?.error || e2.message)); }
                e.target.value = ''; setTimeout(() => setBackupMsg(''), 5000);
              }} />
            </label>
            <button className="btn btn-ghost text-sm" onClick={async () => {
              if (!showBackups) { const r = await api.get('/backups'); setBackups(r.data); }
              setShowBackups(p => !p);
            }}>{showBackups ? 'הסתר' : 'הצג גיבויים'}</button>
          </div>
        </div>
        {backupMsg && <p className="text-sm mt-2">{backupMsg}</p>}
        <p className="text-xs text-gray-400 mt-1">גיבוי אוטומטי נשמר לפני כל הפעלת אלגוריתם ולפני מחיקת הכל (עד 20 גיבויים)</p>

        {showBackups && (
          <div className="mt-3 space-y-2">
            {backups.length === 0 && <p className="text-sm text-gray-500">אין גיבויים עדיין</p>}
            {backups.map(b => {
              const label = b.filename
                .replace(/^db_/, '').replace(/\.json$/, '')
                .replace('before-generate', 'לפני אלגוריתם')
                .replace('before-clear-all', 'לפני מחיקת הכל')
                .replace('before-restore', 'לפני שחזור')
                .replace('manual', 'ידני')
                .replace('auto', 'אוטומטי');
              const date = new Date(b.created_at).toLocaleString('he-IL');
              const kb = (b.size / 1024).toFixed(0);
              return (
                <div key={b.filename} className="flex items-center justify-between gap-2 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-sm">
                  <div>
                    <span className="font-medium">{date}</span>
                    <span className="text-gray-500 mr-2">({label}, {kb} KB)</span>
                  </div>
                  <div className="flex gap-2">
                    <button className="btn btn-ghost text-xs text-blue-700 border-blue-200 hover:bg-blue-50" onClick={async () => {
                      if (!confirm(`לשחזר את המצב מ-${date}?\n\nהמצב הנוכחי יישמר כגיבוי אוטומטי לפני השחזור.`)) return;
                      try {
                        const r = await api.post(`/backups/restore/${b.filename}`);
                        setBackupMsg('✅ ' + r.data.message + ' — טוען מחדש...');
                        setTimeout(() => window.location.reload(), 1500);
                      } catch (e) { setBackupMsg('❌ ' + (e.response?.data?.error || 'שגיאה בשחזור')); }
                    }}>שחזר</button>
                    <button className="text-xs text-red-400 hover:text-red-600" onClick={async () => {
                      if (!confirm('למחוק גיבוי זה?')) return;
                      await api.delete(`/backups/${b.filename}`);
                      setBackups(p => p.filter(x => x.filename !== b.filename));
                    }}>✕</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>}

      {/* Preferred room summary */}
      {!readOnly && <div className="card">
        <h3 className="font-semibold mb-3 text-gray-700">חדר מועדף לפי עובד</h3>
        <p className="text-xs text-gray-500 mb-3">מה כל עובד ביקש כחדר קבוע. ריק = לא הוגדרה העדפה.</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-gray-100 text-right">
                <th className="border border-gray-200 px-3 py-2 font-semibold">שם</th>
                <th className="border border-gray-200 px-3 py-2 font-semibold">תפקיד</th>
                <th className="border border-gray-200 px-3 py-2 font-semibold">חדר מועדף</th>
                <th className="border border-gray-200 px-3 py-2 font-semibold">ימי עבודה</th>
              </tr>
            </thead>
            <tbody>
              {users.filter(u => schedules.some(s => s.user_id === u.id)).map(u => {
                const userSlots = schedules.filter(s => s.user_id === u.id);
                const prefRoom = userSlots.find(s => s.room_name)?.room_name || null;
                const workDays = [...new Set(userSlots.map(s => DAYS[s.day_of_week]))].join(', ');
                return (
                  <tr key={u.id} className="hover:bg-gray-50">
                    <td className="border border-gray-200 px-3 py-1.5 font-medium">{u.name}</td>
                    <td className="border border-gray-200 px-3 py-1.5 text-gray-600">{ROLES[u.role] || u.role}</td>
                    <td className="border border-gray-200 px-3 py-1.5">
                      {prefRoom
                        ? <span className="text-blue-700 font-medium">{prefRoom}</span>
                        : <span className="text-gray-400 text-xs">—</span>}
                    </td>
                    <td className="border border-gray-200 px-3 py-1.5 text-gray-600 text-xs">{workDays}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>}
    </div>
  );
}
