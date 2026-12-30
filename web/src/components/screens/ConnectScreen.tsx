import Chat from '../../Chat'

export function ConnectScreen({ initialCode }: { initialCode?: string }) {
  return (
    <div className="retro-chat">
      <Chat embedded initialCode={initialCode} />
    </div>
  )
}
