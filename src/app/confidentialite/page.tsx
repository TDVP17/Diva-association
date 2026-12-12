import { permanentRedirect } from "next/navigation";

export default function ConfidentialiteRedirectPage() {
  permanentRedirect("/privacy-policy");
}
