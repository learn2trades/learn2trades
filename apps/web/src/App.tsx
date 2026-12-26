import { BrowserRouter, Route, Routes, useParams, useSearchParams } from "react-router-dom";
import { Footer } from "./components/Footer";
import { ApiHealth } from "./components/ApiHealth";
import { Navbar } from "./components/Navbar";
import { LandingPage } from "./site-pages/Landing";
import {
  AdminPlaceholderPage,
  DashboardPlaceholderPage,
  LoginPage,
  NotFoundPage,
  SignupPage,
} from "./site-pages/AccountPages";

function ReferralRoute() {
  const { code = "" } = useParams();
  const validCode = /^(?=.*\d)[a-z0-9]{7}$/.test(code);
  return validCode ? <SignupPage referralCode={code} /> : <NotFoundPage />;
}

function SignupRoute() {
  const [searchParams] = useSearchParams();
  return <SignupPage plan={searchParams.get("plan") ?? undefined} />;
}

function AppLayout() {
  return (
    <>
      <Navbar />
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupRoute />} />
        <Route path="/dashboard" element={<DashboardPlaceholderPage />} />
        <Route path="/admin" element={<AdminPlaceholderPage />} />
        <Route path="/:code" element={<ReferralRoute />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      <Footer />
      <ApiHealth />
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppLayout />
    </BrowserRouter>
  );
}
