import { useSeoMeta } from '@unhead/react';

const Index = () => {
  useSeoMeta({
    title: 'Daybook — Kalender & Aufgaben',
    description: 'Private Kalender- und Aufgaben-App: Termine aus ICS-Upload, Aufgaben mit Heute/Morgen/Irgendwann, Wiederholungen und ICS-Export.',
  });

  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="text-center">
        <h1 className="text-4xl font-bold mb-4">Daybook</h1>
        <p className="text-xl text-muted-foreground">Kalender & Aufgaben — im Aufbau.</p>
      </div>
    </div>
  );
};

export default Index;
