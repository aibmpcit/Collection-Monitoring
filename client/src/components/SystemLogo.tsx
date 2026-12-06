/** The app's mark: navy and blue bars under an orange check on a white disc, in the colours and style of the BMPC
 * Farm Tracker logo. The disc keeps it readable on the blue sidebar and the dark sign-in panel. */
export function SystemLogo({ className = "h-12 w-12" }: { className?: string }) {
  return <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="Collection Monitoring logo"
    width={64} height={64} className={`shrink-0 rounded-full object-contain ${className}`} />;
}
