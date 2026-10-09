import { useEffect, useState } from "react";
import { FolderCog, ScanSearch, Sparkles } from "lucide-react";
import type { DetectedLibraryPaths } from "../lib/types";

// UX Consolidation Plan U5: the first-run flow is welcome -> detect ->
// confirm folders -> first scan -> land on the Home summary. It is one
// skippable Home section, never a blocking modal, so navigation and existing
// flows keep working while it is visible. It never repeats once dismissed.

interface FirstRunFlowProps {
  detectedPaths: DetectedLibraryPaths | null;
  isScanning: boolean;
  scanReady: boolean;
  onDetect: () => void;
  onApplyDetected: () => void;
  onScan: () => void;
  onSkip: () => void;
  onFinish: () => void;
}

type FirstRunStep = "welcome" | "folders" | "scan";

export function FirstRunFlow({
  detectedPaths,
  isScanning,
  scanReady,
  onDetect,
  onApplyDetected,
  onScan,
  onSkip,
  onFinish,
}: FirstRunFlowProps) {
  const [step, setStep] = useState<FirstRunStep>("welcome");

  useEffect(() => {
    if (step === "scan" && scanReady && !isScanning) {
      onFinish();
    }
  }, [step, scanReady, isScanning, onFinish]);

  const hasAnyDetected = Boolean(
    detectedPaths?.modsPath || detectedPaths?.trayPath || detectedPaths?.downloadsPath,
  );

  return (
    <section className="first-run-card" aria-label="First-run welcome">
      <div className="first-run-copy">
        <div className="eyebrow">
          <Sparkles size={14} />
          Welcome
        </div>
        {step === "welcome" ? (
          <>
            <h2>See what's in your Sims 4 folders, check new downloads, and tidy up - without ever losing a file.</h2>
            <p>
              SimSuite previews everything before any file ever moves. Three
              quick steps and Home shows your real library.
            </p>
          </>
        ) : step === "folders" ? (
          <>
            <h2>These Sims 4 folders were found on this computer.</h2>
            <ul className="first-run-paths">
              <li>
                <strong>Mods</strong>
                <span>{detectedPaths?.modsPath ?? "Not found - pick it yourself below."}</span>
              </li>
              <li>
                <strong>Tray</strong>
                <span>{detectedPaths?.trayPath ?? "Not found - pick it yourself below."}</span>
              </li>
              <li>
                <strong>Downloads</strong>
                <span>{detectedPaths?.downloadsPath ?? "Not found - pick it yourself below."}</span>
              </li>
            </ul>
          </>
        ) : (
          <>
            <h2>Folders linked. One scan makes the counts real.</h2>
            <p>
              You can keep exploring while it runs; Home updates when the scan
              finishes.
            </p>
          </>
        )}
      </div>

      <div className="first-run-actions">
        {step === "welcome" ? (
          <>
            <button
              type="button"
              className="primary-action"
              onClick={() => {
                onDetect();
                setStep("folders");
              }}
            >
              <FolderCog size={14} />
              Find my Sims folders
            </button>
            <button type="button" className="secondary-action" onClick={onSkip}>
              Skip for now
            </button>
          </>
        ) : step === "folders" ? (
          <>
            <button
              type="button"
              className="primary-action"
              disabled={!hasAnyDetected}
              onClick={() => {
                onApplyDetected();
                setStep("scan");
              }}
            >
              <FolderCog size={14} />
              Use these folders
            </button>
            <button type="button" className="secondary-action" onClick={onSkip}>
              Skip for now
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="primary-action"
              disabled={isScanning}
              onClick={onScan}
            >
              <ScanSearch size={14} />
              {isScanning ? "Scanning..." : "Scan now"}
            </button>
            <button type="button" className="secondary-action" onClick={onSkip}>
              Skip for now
            </button>
          </>
        )}
      </div>
    </section>
  );
}
