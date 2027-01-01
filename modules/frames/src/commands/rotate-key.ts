import command from "./_migration";

export default command({
  name: "rotate-key",
  description:
    "Rehearse signed reference validator rotation and recovery on disposable forks.",
  smartSupport: {
    kind: "incompatible",
    reason: "A migration rehearsal needs independent disposable forks.",
  },
});
