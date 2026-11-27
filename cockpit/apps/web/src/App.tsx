import { lazy, Suspense, type ReactNode } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { withDemoDelay } from "./api";
import { HermesLoader } from "./components/HermesLoader";
import { AgentDetailPage, AgentsPage } from "./pages/Agents";
import { EnrollPage, LoginPage } from "./pages/Auth";
import { FichiersPage } from "./pages/Fichiers";
import { HomePage } from "./pages/Home";
import { MemoirePage } from "./pages/Memoire";
import { DemanderPage, FeatureGate, JournalPage, NotFoundPage } from "./pages/Misc";
import { NativePage } from "./pages/Native";
import { PaperclipPage } from "./pages/Paperclip";
import { SalonsPage } from "./pages/Salons";
import { ServeurPage } from "./pages/Serveur";

// Page lourde chargée à la demande (rendu 3D du QG). En démo, ?mockslow= retarde aussi ces chargements.
const QgPage = lazy(withDemoDelay(() => import("./pages/Qg")));

// Attente d'une page : variante sobre dans la coque (rien pendant 600 ms, donc invisible si le chargement est rapide).
const lazyPage = (node: ReactNode, label: string) => (
  <Suspense fallback={<div className="page page-loading"><HermesLoader variant="sobre" layout="inline" label={label} /></div>}>{node}</Suspense>
);

export function App() {
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/enroll" element={<EnrollPage />} />
        <Route element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="demander" element={<DemanderPage />} />
          <Route path="agents" element={<AgentsPage />} />
          <Route path="agents/:id" element={<AgentDetailPage />} />
          <Route path="salons" element={<SalonsPage />} />
          <Route path="qg" element={lazyPage(<QgPage />, "Le QG se met en place…")} />
          <Route path="paperclip" element={<FeatureGate feature="paperclip"><PaperclipPage /></FeatureGate>} />
          <Route path="memoire" element={<FeatureGate feature="files"><MemoirePage /></FeatureGate>} />
          <Route path="serveur" element={<ServeurPage />} />
          <Route path="fichiers" element={<FeatureGate feature={["files", "storage"]}><FichiersPage /></FeatureGate>} />
          <Route path="journal" element={<JournalPage />} />
          <Route path="native/:cell" element={<NativePage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
