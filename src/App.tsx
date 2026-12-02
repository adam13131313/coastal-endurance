import { lazy, Suspense } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { CurrencyProvider } from "@/context/CurrencyContext";
import ScrollToTop from "@/components/ScrollToTop";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import Home from "./pages/Home";

const Product = lazy(() => import("./pages/Product"));
const Ingredients = lazy(() => import("./pages/Ingredients"));
const About = lazy(() => import("./pages/About"));
const Contact = lazy(() => import("./pages/Contact"));
const Cart = lazy(() => import("./pages/Cart"));
const Privacy = lazy(() => import("./pages/Privacy"));
const Terms = lazy(() => import("./pages/Terms"));
const NotFound = lazy(() => import("./pages/NotFound"));
const Auth = lazy(() => import("./pages/Auth"));
const Account = lazy(() => import("./pages/Account"));
const FieldTeam = lazy(() => import("./pages/FieldTeam"));
const Brand = lazy(() => import("./pages/Brand"));
const FieldNotes = lazy(() => import("./pages/FieldNotes"));
const FieldNote = lazy(() => import("./pages/FieldNote"));
const Unsubscribe = lazy(() => import("./pages/Unsubscribe"));
const CheckoutSuccess = lazy(() => import("./pages/CheckoutSuccess"));
const CheckoutCancel = lazy(() => import("./pages/CheckoutCancel"));
const Admin = lazy(() => import("./pages/Admin"));
const Gift = lazy(() => import("./pages/Gift"));

const queryClient = new QueryClient();

const AppContent = () => {
  return (
    <BrowserRouter>
      <ScrollToTop />
      <div className="flex flex-col min-h-screen">
        <Header />
        <div className="flex-1">
          <Suspense fallback={<main className="min-h-[40vh] bg-background" aria-busy="true" />}>
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/product" element={<Product />} />
              <Route path="/ingredients" element={<Ingredients />} />
              <Route path="/about" element={<About />} />
              <Route path="/contact" element={<Contact />} />
              <Route path="/cart" element={<Cart />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/terms" element={<Terms />} />
              <Route path="/auth" element={<Auth />} />
              <Route path="/account" element={<Account />} />
              <Route path="/field-team" element={<FieldTeam />} />
              {/* Unlinked, noindex working brief for creative review — shared by URL only. */}
              <Route path="/brand" element={<Brand />} />
              {/* Retired campaign page; the redirect keeps old inbound links working. */}
              <Route path="/fathers-day" element={<Navigate to="/product" replace />} />
              <Route path="/field-notes" element={<FieldNotes />} />
              <Route path="/field-notes/:slug" element={<FieldNote />} />
              <Route path="/unsubscribe" element={<Unsubscribe />} />
              <Route path="/checkout/success" element={<CheckoutSuccess />} />
              <Route path="/checkout/cancel" element={<CheckoutCancel />} />
              <Route path="/gift/:token" element={<Gift />} />
              <Route path="/admin" element={<Admin />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        </div>
        <Footer />
      </div>
    </BrowserRouter>
  );
};

const App = () => (
  <HelmetProvider>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <CurrencyProvider>
          <Toaster />
          <Sonner />
          <AppContent />
        </CurrencyProvider>
      </TooltipProvider>
    </QueryClientProvider>
  </HelmetProvider>
);

export default App;
