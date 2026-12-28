import { createRoot } from 'react-dom/client'
import { ConsumeChatV2 } from '@/components/consume/ConsumeChatV2'

// Browser component tests only. This entry point is outside the Next application.
createRoot(document.getElementById('chat')!).render(
  <ConsumeChatV2
    chartId="10000000-0000-4000-8000-000000000001"
    chartName="Test chart"
    reports={[]}
    conversations={[]}
    capabilityGateState={{ state: 'ready', capabilities: [] }}
  />,
)
