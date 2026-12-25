import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Boot } from "./shell/parts.tsx";
import "./styles.css";
import "./theme.ts";

const root = createRoot(document.getElementById("root") as HTMLElement);
const fail = (error: unknown): void => {
  console.error(error);
  root.render(<Boot failed />);
};
root.render(<Boot />);
if (window.location.pathname.startsWith("/patient")) {
  // Espace patient : pas de Keycloak, connexion par code envoyé par SMS.
  import("./patient/PatientApp.tsx")
    .then(({ PatientApp }) =>
      root.render(
        <StrictMode>
          <PatientApp />
        </StrictMode>,
      ),
    )
    .catch(fail);
} else {
  // L'application se charge pendant la vérification de la connexion.
  const app = import("./App.tsx");
  app.catch(() => {});
  import("./auth.ts")
    .then(({ ensureSignedIn }) => ensureSignedIn())
    .then(async (user) => {
      if (!user) return;
      const { App } = await app;
      root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
    })
    .catch(fail);
}
