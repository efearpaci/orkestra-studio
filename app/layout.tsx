import '@fontsource-variable/inter'
import '@fontsource-variable/manrope'
import './style.css'
import './chat.css'
export const metadata={title:'Orkestra Studio',description:'Your local agent workspace'}
export default function Layout({children}:{children:React.ReactNode}){return <html lang="en" data-theme="dark" suppressHydrationWarning><body>{children}</body></html>}
