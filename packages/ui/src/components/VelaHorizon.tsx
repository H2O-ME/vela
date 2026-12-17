import { VelaLogoMark } from "./VelaLogo.js";

/** 帆船使用原始透明标志，水面和远景随主题调整。 */
export function VelaHorizon() {
  return (
    <div aria-hidden="true" className="pointer-events-none relative aspect-[4/1] w-[min(19rem,76%,42dvh)] shrink-0 select-none text-foreground-subtle">
      <svg viewBox="0 0 400 100" fill="none" className="absolute inset-0 size-full" strokeLinecap="round" strokeLinejoin="round">
        <path fill="currentColor" opacity=".06" d="M28 70Q54 63 68 56T95 54L123 64L140 61L165 70ZM238 70L267 61Q278 56 288 58L316 45Q324 41 335 48L371 70Z" />
        <path fill="currentColor" opacity=".1" d="M49 70L96 62Q104 60 115 64L138 70ZM256 70L299 57Q308 54 317 58L355 70Z" />
        <g stroke="currentColor" strokeWidth="1.5">
          <path opacity=".28" d="M8 70H74M83 70H148M249 70H325M337 70H392M111 80H152M249 80H276M302 75H343M69 75H96M227 90H245M145 86H165" />
          <path opacity=".6" d="M152 75H180M188 75H229M236 75H256M172 80H213M221 80H234M183 86H220M195 92H207" />
          <path opacity=".55" d="M131 34Q137 33 141 38Q143 32 151 30M254 24Q260 23 265 28Q268 21 276 19M282 36Q286 35 289 38Q291 34 296 33" />
        </g>
      </svg>
      <VelaLogoMark className="absolute bottom-[30%] left-1/2 h-[54%] w-auto -translate-x-1/2" />
    </div>
  );
}

/** 对应 ZCode root/RootStartupLoading，等待端口与后台错误共用同一个启动壳。 */
export function BootScreen({ message, failed = false }: { message: string; failed?: boolean }) {
  return (
    <main className="vela-boot-fade flex h-full flex-col items-center justify-center bg-background px-6 pb-[8dvh] text-center app-drag">
      <VelaHorizon />
      <h1 className="mt-4 text-ui-welcome font-medium text-foreground">Vela</h1>
      <p role={failed ? "alert" : "status"} className="mt-2 max-w-sm text-ui-base text-foreground-subtle app-no-drag">{message}</p>
    </main>
  );
}
