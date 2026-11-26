import type { ReactNode } from "react";
import "../../ux.css";
import { FeedbackProvider } from "@/components/ux/feedback";

export default function SharedGalleryLayout({ children }: { children: ReactNode }) {
  return (
    <FeedbackProvider>
      <div className="ux ux-guest">{children}</div>
    </FeedbackProvider>
  );
}
