import Tunnel from './Tunnel'

export default function Chat(props: { embedded?: boolean; initialCode?: string }) {
  return <Tunnel chat {...props} />
}
