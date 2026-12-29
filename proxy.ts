import { clerkMiddleware } from '@clerk/nextjs/server'
import { getClerkServerConfig } from '@/src/lib/clerk-config'

export default clerkMiddleware(
  () => {},
  async () => {
    const { publishableKey, secretKey } = await getClerkServerConfig()
    return { publishableKey, secretKey }
  },
)

export const config = {
  matcher: [
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    '/(api|trpc)(.*)',
  ],
}
