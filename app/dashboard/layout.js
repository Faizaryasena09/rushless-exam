"use client";
import { useState, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import Sidebar from '../components/Sidebar';
import Header from '../components/Header';
import { Toaster } from 'sonner';
import { useLanguage } from '../context/LanguageContext';
import { UserProvider } from '../context/UserContext';

// Client fetch dengan batas waktu. Tanpa ini, kalau API macet (DB/Redis tidak
// merespons), layout berhenti di state `loading` selamanya dan pengguna hanya
// melihat spinner.
const CLIENT_FETCH_TIMEOUT_MS = 15000;
async function fetchWithTimeout(url, options = {}, timeoutMs = CLIENT_FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export default function DashboardLayout({ children }) {
  const pathname = usePathname();
  const { t } = useLanguage();
// Sidebar terbuka secara default di layar lebar (>= lg)
  const [sidebarOpen, setSidebarOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1024);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [license, setLicense] = useState(null);

  useEffect(() => {
    const isLarge = () => window.innerWidth >= 1024; // 1024px = breakpoint 'lg' Tailwind

    // Pastikan sidebar tetap terbuka saat一开始 di layar lebar
    if (isLarge()) setSidebarOpen(true);

    // Sesuaikan otomatis saat jendela di-resize / orientasi berubah
    const handleResize = () => {
      if (isLarge()) setSidebarOpen(true);
      else setSidebarOpen(false);
    };

    let resizeTimer;
    const handleResizeDebounced = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(handleResize, 120);
    };

    window.addEventListener('resize', handleResizeDebounced);
    window.addEventListener('orientationchange', handleResize);

    let sse;
    let handleUnload;
    const fetchUserSession = async () => {
      try {
        const response = await fetchWithTimeout('/api/user-session');
        if (response.ok) {
          const data = await response.json();
          setUser(data.user);
        } else if (response.status === 401) {
          window.location.href = '/?redirect=' + encodeURIComponent(pathname);
        }
      } catch (error) {
        console.error('Failed to fetch user session:', error);
      } finally {
        setLoading(false);
      }
    };

    const applyLicenseStatus = (data) => {
      setLicense(data);
      const active = data?.status === 'active';
      if (!active && pathname !== '/dashboard/license') {
        window.location.href = '/dashboard/license';
      }
    };

    const fetchLicenseStatus = async () => {
      try {
        const res = await fetchWithTimeout('/api/license');
        if (res.ok) {
          const data = await res.json();
          applyLicenseStatus(data);
        }
      } catch (error) {
        console.error('Failed to fetch license status:', error);
      }
    };

    const setupSessionStream = () => {
      if (sse) sse.close();
      
      sse = new EventSource('/api/user-session/stream');
      
      // Fallback: Notify server immediately on tab closure
      const handleUnloadAction = () => {
          // Use sendBeacon for reliable delivery on closure
          navigator.sendBeacon('/api/user-session/offline');
      };
      handleUnload = handleUnloadAction;

      window.addEventListener('beforeunload', handleUnload);
      window.addEventListener('unload', handleUnload);

      sse.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.status === 'force_logout') {
            sse.close();
            window.removeEventListener('beforeunload', handleUnload);
            window.removeEventListener('unload', handleUnload);
            window.location.href = '/';
          } else if (data.status === 'invalid' || data.status === 'expired') {
            sse.close();
            window.removeEventListener('beforeunload', handleUnload);
            window.removeEventListener('unload', handleUnload);
            window.location.href = '/?redirect=' + encodeURIComponent(pathname);
          } else if (data.status === 'active' && data.user) {
            setUser(data.user);
          }
        } catch (e) {
          console.error("Failed to parse session stream data", e);
        }
      };

      sse.onerror = (err) => {
        console.error("Session stream connection error, retrying in 10s...", err);
        sse.close();
        // Fallback to manual check and then try to restablish stream
        setTimeout(() => {
          fetchUserSession();
          setupSessionStream();
        }, 10000);
      };
    };

    fetchUserSession().then(async () => {
      await fetchLicenseStatus();
      if (!isExamTaking) { // For exam taking, we might want to keep it simple or use the exam's own SSE
        setupSessionStream();
      }
    });

    // License Heartbeat lokal (tidak ada request ke server lisensi eksternal).
    const licenseHeartbeat = setInterval(() => {
        fetchLicenseStatus();
    }, 60000);

    return () => {
      clearInterval(licenseHeartbeat);
      clearTimeout(resizeTimer);
      window.removeEventListener('resize', handleResizeDebounced);
      window.removeEventListener('orientationchange', handleResize);
      if (sse) sse.close();
      if (handleUnload) {
        window.removeEventListener('beforeunload', handleUnload);
        window.removeEventListener('unload', handleUnload);
      }
    };
  }, []);

  const isPreview = pathname.includes('/preview/');
  const isExamTaking = pathname.includes('/exams/kerjakan/');
  const isHasil = pathname.includes('/exams/hasil/');
  const isStudent = user?.roleName === 'student';

  if (loading) {
    return (
      <div className="relative flex h-screen bg-gray-100 dark:bg-slate-900 overflow-hidden">
        <div className="flex-1 flex flex-col">
          {(!isPreview && !isExamTaking) && <Header user={null} isLoading={true} showToggleButton={false} />}
          <main className="flex-1 overflow-x-hidden overflow-y-auto">
            <div className={`container mx-auto ${isPreview ? 'px-0 py-0' : 'px-6 py-8'}`}>
              <div className="dark:text-slate-300">{!isPreview && t('layout_loading')}</div>
            </div>
          </main>
        </div>
      </div>
    );
  }

  return (
    <UserProvider value={{ user, loading }}>
      <div className="dashboard-shell relative flex h-screen bg-gray-100 dark:bg-slate-900 overflow-hidden">
        {(!isStudent && !isPreview && !isExamTaking && !isHasil) && <Sidebar sidebarOpen={sidebarOpen} setSidebarOpen={setSidebarOpen} license={license} />}
        <div className={`dashboard-content flex-1 flex flex-col transition-all duration-300 ${(sidebarOpen && !isStudent && !isPreview && !isExamTaking && !isHasil) ? 'lg:ml-64' : ''}`}>
          {(!isPreview && !isExamTaking && !isHasil) && (
            <Header
              user={user}
              isLoading={loading}
              toggleSidebar={() => setSidebarOpen(!sidebarOpen)}
              showToggleButton={!isStudent}
            />
          )}
          <main className="dashboard-main flex-1 overflow-x-hidden overflow-y-auto">
            <div className={`dashboard-container w-full ${(isPreview || isExamTaking || isHasil) ? 'px-0 py-0' : 'px-4 sm:px-6 py-4 sm:py-8'}`}>
              {license && license.status !== 'active' && (
                <div className="print-hidden mb-4 rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 flex items-start gap-3">
                  <span className="mt-0.5 grid place-items-center w-7 h-7 rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 text-xs font-black">!</span>
                  <div className="min-w-0">
                    <p className="text-sm font-extrabold text-rose-800 dark:text-rose-200">
                      {license.mode === 'unlicensed'
                        ? 'Aplikasi Belum Dilisensi — Mode Terbatas Maks. 2 User'
                        : `Lisensi Bermasalah — ${license.reason || license.status}`}
                    </p>
                    <p className="text-xs text-rose-700/80 dark:text-rose-300/80 mt-0.5">
                      Fitur ujian, bank soal, live control, dan laporan dikunci. Aktifkan lisensi offline di halaman ini.
                    </p>
                  </div>
                </div>
              )}
              {children}
            </div>
          </main>
        </div>
        <Toaster position="top-right" richColors />
      </div>
    </UserProvider>
  );
}
