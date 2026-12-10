// Owner: Bhavaneeth. C0 stub.
import { useParams } from 'react-router-dom'

export default function CenterPWA() {
  const { id } = useParams()
  return <main className="p-6"><h1 className="text-2xl font-semibold">CenterPWA</h1><p>Center {id}: C0 stub (owner: Bhavaneeth)</p></main>
}
