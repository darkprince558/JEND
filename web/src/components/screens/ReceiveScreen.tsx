import { TransferDesk } from '../../TransferDesk'
export function ReceiveScreen({ initialCode }: { initialCode?: string }) {
  return <TransferDesk embedded="receive" initialCode={initialCode} />
}
