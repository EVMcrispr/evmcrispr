import command from "./_migration";

export default command({
  name: "migrate",
  description:
    "Rehearse signed reference account migration and recovery on disposable forks.",
  smartSupport: {
    kind: "incompatible",
    reason: "A migration rehearsal needs independent disposable forks.",
  },
});
